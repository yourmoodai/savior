use crate::{abi::*, read_frame, write_frame};
use libloading::Library;
use savior::{MAX_TEXT_BYTES, Span};
use std::{io, path::Path, ptr};

fn load(path: &Path) -> Result<Library, ()> {
    // Loading executes native constructors. Only the disposable worker calls this.
    #[cfg(windows)]
    unsafe {
        use libloading::os::windows::*;
        Library::load_with_flags(
            path,
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
        .map(Into::into)
        .map_err(|_| ())
    }
    #[cfg(unix)]
    unsafe {
        use libloading::os::unix::*;
        Library::open(Some(path), RTLD_LOCAL | RTLD_NOW)
            .map(Into::into)
            .map_err(|_| ())
    }
}

pub(super) fn run(path: &Path, capability: crate::Capability) -> Result<(), ()> {
    let library = load(path)?;
    // A conforming module owns its table and instance for the library lifetime.
    // Validate the fixed prefix before accessing any version-specific fields.
    let api = unsafe {
        let entry = library
            .get::<unsafe extern "C" fn() -> *const Api>("savior_filter_v1")
            .map_err(|_| ())?;
        let table = entry();
        let header = table.cast::<Header>().as_ref().ok_or(())?;
        if header.version != 1
            || header.size as usize != size_of::<Api>()
            || header.capability != capability as u32
        {
            return Err(());
        }
        &*table
    };
    let create = api.create.ok_or(())?;
    let detect = api.detect.ok_or(())?;
    let destroy = api.destroy.ok_or(())?;
    let mut instance = ptr::null_mut();
    // The API transfers a non-null instance on successful creation only.
    if unsafe { create(&mut instance) } != 0 || instance.is_null() {
        return Err(());
    }
    let result = (|| {
        let input = read_frame(io::stdin().lock(), MAX_TEXT_BYTES)?;
        savior::validate_text(std::str::from_utf8(&input).map_err(|_| ())?).map_err(|_| ())?;
        let mut spans = vec![Candidate::default(); MAX_TEXT_BYTES * 2];
        let mut count = 0;
        // Buffers live through this synchronous call. Never trust the returned length.
        if unsafe {
            detect(
                instance,
                input.as_ptr(),
                input.len() as u32,
                spans.as_mut_ptr(),
                spans.len() as u32,
                &mut count,
            )
        } != 0
        {
            return Err(());
        }
        let output: Vec<_> = spans
            .get(..count as usize)
            .ok_or(())?
            .iter()
            .map(|s| Span {
                start: s.start as usize,
                end: s.end as usize,
                score: s.score,
            })
            .collect();
        write_frame(
            io::stdout().lock(),
            &serde_json::to_vec(&output).map_err(|_| ())?,
        )
    })();
    // Destroy exactly once, before dropping the library.
    unsafe { destroy(instance) };
    result
}
