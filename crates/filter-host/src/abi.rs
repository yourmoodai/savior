//! C layout shared by the worker and example extensions.
use std::ffi::c_void;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Candidate {
    pub start: u32,
    pub end: u32,
    pub score: f32,
}
#[repr(C)]
pub struct Header {
    pub version: u32,
    pub size: u32,
    pub capability: u32,
}
#[repr(C)]
pub struct Api {
    pub header: Header,
    pub create: Option<unsafe extern "C" fn(*mut *mut c_void) -> i32>,
    pub detect: Option<
        unsafe extern "C" fn(*mut c_void, *const u8, u32, *mut Candidate, u32, *mut u32) -> i32,
    >,
    pub destroy: Option<unsafe extern "C" fn(*mut c_void)>,
}
const _: () = assert!(size_of::<Candidate>() == 12 && size_of::<Api>() == 40);
