use std::{env, io, process::Command};

pub fn launch() -> io::Result<i32> {
    let binary =
        env::current_exe()?.with_file_name(format!("savior-network{}", env::consts::EXE_SUFFIX));
    let mut command = Command::new(binary);
    command.args(env::args_os().skip(2));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(command.exec())
    }
    #[cfg(windows)]
    {
        own_gateway_lifetime()?;
        Ok(command.status()?.code().unwrap_or(1))
    }
}

#[cfg(windows)]
fn own_gateway_lifetime() -> io::Result<()> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, IntoRawHandle, OwnedHandle};
    use std::ptr;
    use windows_sys::Win32::System::{
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        },
        Threading::GetCurrentProcess,
    };

    // Children inherit the job from birth, including when the caller terminates us during spawn.
    let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            ptr::from_ref(&limits).cast(),
            std::mem::size_of_val(&limits) as u32,
        )
    } == 0
        || unsafe { AssignProcessToJobObject(job.as_raw_handle(), GetCurrentProcess()) } == 0
    {
        return Err(io::Error::last_os_error());
    }
    // Only the wrapper owns this non-inheritable handle. Windows closes it at process exit.
    let _ = job.into_raw_handle();
    Ok(())
}
