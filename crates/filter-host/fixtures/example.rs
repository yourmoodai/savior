//! Build with rustc --edition=2024 --crate-type=cdylib. Synthetic inputs only.
#[path = "../src/abi.rs"]
mod abi;
use abi::*;
use std::ffi::c_void;

unsafe extern "C" fn create(out: *mut *mut c_void) -> i32 {
    unsafe { *out = Box::into_raw(Box::new(0u8)).cast() };
    0
}
unsafe extern "C" fn destroy(instance: *mut c_void) {
    unsafe { drop(Box::from_raw(instance.cast::<u8>())) };
}
unsafe extern "C" fn detect(
    _: *mut c_void,
    bytes: *const u8,
    len: u32,
    spans: *mut Candidate,
    capacity: u32,
    written: *mut u32,
) -> i32 {
    let input = unsafe { std::slice::from_raw_parts(bytes, len as usize) };
    #[cfg(faults)]
    match input {
        b"hang" => std::thread::sleep(std::time::Duration::from_secs(20)),
        b"exit" => std::process::exit(9),
        b"overflow" => {
            unsafe { *written = capacity + 1 };
            return 0;
        }
        b"invalid" => return 1,
        _ => {}
    }
    if capacity == 0 {
        return 1;
    }
    if let Some(start) = input.windows(6).position(|w| w == b"sample") {
        unsafe {
            *written = 1;
            *spans = Candidate {
                start: start as u32,
                end: start as u32 + 6,
                score: 1.0,
            };
            #[cfg(faults)]
            if input.starts_with("é".as_bytes()) {
                (*spans).start = 1;
            }
        }
    } else {
        unsafe {
            *written = 0;
        }
    }
    0
}
static API: Api = Api {
    header: Header {
        #[cfg(wrong_version)]
        version: 2,
        #[cfg(not(wrong_version))]
        version: 1,
        size: size_of::<Api>() as u32,
        #[cfg(mask_word)]
        capability: 2,
        #[cfg(not(mask_word))]
        capability: 1,
    },
    create: Some(create),
    detect: Some(detect),
    destroy: Some(destroy),
};
#[unsafe(no_mangle)]
pub extern "C" fn savior_filter_v1() -> *const Api {
    &API
}
