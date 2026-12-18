//! Render validated, ordered UTF-8 byte ranges without retaining input.
use std::ops::Range;

pub fn render<'a>(
    text: &str,
    edits: impl Iterator<Item = (Range<usize>, &'a str)>,
    output_bytes: usize,
) -> String {
    let mut output = String::with_capacity(output_bytes);
    let mut cursor = 0;
    for (span, marker) in edits {
        output.push_str(&text[cursor..span.start]);
        output.push_str(marker);
        cursor = span.end;
    }
    output.push_str(&text[cursor..]);
    debug_assert_eq!(output.len(), output_bytes);
    output
}
