use crate::{
    LabResult,
    encoder::{Logits, label},
};
use savior::editing::{Edit, Submission};
use serde_json::{Value, json};
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

pub fn decode(
    submission: Submission<'_>,
    offsets: &[(usize, usize)],
    logits: &Logits,
) -> LabResult<Value> {
    let text = submission.source();
    let words: Vec<_> = text
        .unicode_word_indices()
        .map(|(a, w)| a..a + w.len())
        .collect();
    let mut edits = Vec::new();
    let mut evidence = Vec::new();
    let mut propose = |r: Range<usize>, e| {
        evidence.push(json!({"kind":format!("{e:?}"),"start":r.start,"end":r.end}));
        edits.push(submission.propose(r, e));
    };
    let mut removed: Option<Range<usize>> = None;
    let mut last_word = None;
    let mut abstain = None;
    for (i, &(a, b)) in offsets.iter().enumerate() {
        if a >= b || text.get(a..b).is_none() || (i > 0 && offsets[i - 1].1 > a) {
            return Ok(json!({"error":"unsafe_token_offsets","proposals":evidence}));
        }
        let w = label(&logits["word"][i]);
        let c = label(&logits["context"][i]);
        if w.is_none() || c.is_none() {
            abstain = Some("ambiguous_prediction");
        }
        let j = words.partition_point(|word| word.end <= a);
        if let Some(word) = words.get(j).filter(|word| word.start <= a && b <= word.end) {
            if last_word.is_some_and(|(prev, tag)| prev == j && tag != w) {
                abstain = Some("ambiguous_word");
            }
            if w == Some(1) && last_word.is_none_or(|(prev, _)| prev != j) {
                propose(word.clone(), Edit::MaskWord);
            }
            last_word = Some((j, w));
        } else if w == Some(1) {
            abstain = Some("unsafe_word_boundary");
        }
        if let Some(r) = removed.as_mut() {
            if c == Some(1) && text[r.end..a].chars().all(char::is_whitespace) {
                r.end = b;
                continue;
            }
            let end = r.end + text[r.end..a].len()
                - text[r.end..a].trim_start_matches(char::is_whitespace).len();
            propose(r.start..end, Edit::RemoveAside);
            removed = None;
        }
        match c {
            Some(1) => removed = Some(a..b),
            Some(2) => propose(a..a + 1, Edit::CapitalizeStart),
            _ => (),
        }
    }
    if let Some(r) = removed {
        propose(r, Edit::RemoveAside);
    }
    if let Some(code) = abstain {
        return Ok(json!({"error":code,"proposals":evidence}));
    }
    Ok(match submission.apply(edits) {
        Ok(output) => json!({"output":output,"proposals":evidence}),
        Err(e) => json!({"error":e.to_string(),"proposals":evidence}),
    })
}
