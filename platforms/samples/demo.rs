//! Only fixed fixtures cross the sample ABI. Production inference stays out of store probes.
#[path = "../../crates/core/src/render.rs"]
mod render;

use std::ffi::{CString, c_char};
use std::sync::OnceLock;

const PROMPT: &str = "Please fix the damn test before Friday.";
const SPAN: &str = "damn";
const MASK: &str = "@#$%!";

fn masked() -> String {
    let start = PROMPT.find(SPAN).expect("fixture span");
    render::render(
        PROMPT,
        std::iter::once((start..start + SPAN.len(), MASK)),
        PROMPT.len() - SPAN.len() + MASK.len(),
    )
}

/// Static read-only storage owned by Rust for the process lifetime.
#[unsafe(no_mangle)]
pub extern "C" fn savior_demo() -> *const c_char {
    static RESULT: OnceLock<CString> = OnceLock::new();
    RESULT
        .get_or_init(|| {
            CString::new(format!("{PROMPT}\n{SPAN}\n{}", masked())).expect("fixture has no nul")
        })
        .as_ptr()
}

#[test]
fn only_the_fixture_span_changes() {
    assert_eq!(masked(), "Please fix the @#$%! test before Friday.");
    assert_eq!(savior_demo(), savior_demo());
}
