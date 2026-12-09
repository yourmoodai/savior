//! Source-relative proposals for the experimental prompt editor.
use crate::{Error, Result, protected, validate_text};
use std::{
    collections::BTreeSet,
    ops::Range,
    sync::atomic::{AtomicU64, Ordering},
};
use unicode_segmentation::UnicodeSegmentation;

pub const PROFANITY_MASK: &str = "@#$%!";
static NEXT_SUBMISSION: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Edit {
    MaskWord,
    RemoveAside,
    CapitalizeStart,
}

#[derive(Debug, Clone)]
pub struct Proposal {
    submission: u64,
    range: Range<usize>,
    edit: Edit,
}

/// Consuming the submission on apply or dropping it on cancellation retires its identity.
pub struct Submission<'a> {
    source: &'a str,
    id: u64,
}

pub fn begin_submission(source: &str) -> Result<Submission<'_>> {
    validate_text(source)?;
    let id = next_submission_id(&NEXT_SUBMISSION)?;
    Ok(Submission { source, id })
}

fn next_submission_id(counter: &AtomicU64) -> Result<u64> {
    let mut current = counter.load(Ordering::Relaxed);
    loop {
        let next = current.checked_add(1).ok_or(Error::InvalidInput)?;
        match counter.compare_exchange_weak(current, next, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(id) => return Ok(id),
            Err(observed) => current = observed,
        }
    }
}

impl<'a> Submission<'a> {
    pub fn propose(&self, range: Range<usize>, edit: Edit) -> Proposal {
        Proposal {
            submission: self.id,
            range,
            edit,
        }
    }

    pub fn source(&self) -> &'a str {
        self.source
    }

    pub fn apply(self, mut proposals: Vec<Proposal>) -> Result<String> {
        let source = self.source;
        if proposals.is_empty() {
            return Ok(source.to_owned());
        }
        if proposals.len() > crate::MAX_TEXT_BYTES * 2 {
            return Err(Error::InvalidSpan);
        }
        let words: BTreeSet<_> = source
            .unicode_word_indices()
            .map(|(a, w)| (a, a + w.len()))
            .collect();
        let boundaries: BTreeSet<_> = source
            .split_word_bound_indices()
            .map(|(a, _)| a)
            .chain(std::iter::once(source.len()))
            .collect();
        let mut protected = protected::ranges(source);
        protected.sort_by_key(|s| s.start);
        proposals.sort_by_key(|p| (p.range.start, p.range.end));
        if proposals.iter().any(|p| p.submission != self.id) {
            return Err(Error::InvalidSpan);
        }
        proposals.dedup_by(|a, b| a.range == b.range && a.edit == b.edit);
        let mut out = String::with_capacity(source.len());
        let mut cursor = 0;
        let mut sentence_start = true;
        let mut regions = protected.iter().peekable();
        for Proposal { range, edit, .. } in proposals {
            let selected = source.get(range.clone()).ok_or(Error::InvalidSpan)?;
            if selected.is_empty() || range.start < cursor || !boundaries.contains(&range.start) {
                return Err(Error::InvalidSpan);
            }
            while regions.peek().is_some_and(|r| r.end <= range.start) {
                regions.next();
            }
            if regions.peek().is_some_and(|r| r.start < range.end) {
                return Err(Error::ProtectedSpan);
            }
            let retained = &source[cursor..range.start];
            if let Some(last) = retained.trim_end().chars().next_back() {
                sentence_start = matches!(last, '.' | '!' | '?');
            }
            out.push_str(retained);
            match edit {
                Edit::MaskWord if words.contains(&(range.start, range.end)) => {
                    out.push_str(PROFANITY_MASK);
                    sentence_start = false;
                }
                Edit::RemoveAside if boundaries.contains(&range.end) => (),
                Edit::CapitalizeStart
                    if selected.len() == 1
                        && selected.as_bytes()[0].is_ascii_lowercase()
                        && words
                            .range((range.start, 0)..)
                            .next()
                            .is_some_and(|w| w.0 == range.start)
                        && sentence_start =>
                {
                    out.push_str(&selected.to_ascii_uppercase());
                    sentence_start = false;
                }
                _ => return Err(Error::InvalidSpan),
            }
            cursor = range.end;
        }
        out.push_str(&source[cursor..]);
        if out.trim().is_empty() {
            return Err(Error::InvalidInput);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exhausted_ids_cannot_be_reissued() {
        let counter = AtomicU64::new(u64::MAX - 1);
        std::thread::scope(|scope| {
            let first = scope.spawn(|| next_submission_id(&counter));
            let second = next_submission_id(&counter);
            let results = [first.join().unwrap(), second];
            assert!(results.contains(&Ok(u64::MAX - 1)));
            assert!(results.contains(&Err(Error::InvalidInput)));
        });
        assert_eq!(next_submission_id(&counter), Err(Error::InvalidInput));
    }

    #[test]
    fn adjacent_words_and_duplicate_windows_preserve_bytes() {
        let s = begin_submission("🙂 damn\tshit! stale").unwrap();
        let first = s.propose(5..9, Edit::MaskWord);
        let second = s.propose(10..14, Edit::MaskWord);
        assert_eq!(
            s.apply(vec![second, first.clone(), first]).unwrap(),
            "🙂 @#$%!\t@#$%!! stale"
        );
    }

    #[test]
    fn retained_fact_begins_a_sentence() {
        let s = begin_submission("I’m furious this failed again. Fix it.").unwrap();
        let start = s.source.find("this").unwrap();
        let edits = vec![
            s.propose(0..start, Edit::RemoveAside),
            s.propose(start..start + 1, Edit::CapitalizeStart),
        ];
        assert_eq!(s.apply(edits).unwrap(), "This failed again. Fix it.");
    }

    #[test]
    fn only_retained_punctuation_starts_a_sentence_after_a_mask() {
        for (source, expected) in [
            ("damn cache", Err(Error::InvalidSpan)),
            ("damn! cache", Ok("@#$%!! Cache".to_owned())),
        ] {
            let s = begin_submission(source).unwrap();
            let start = source.find("cache").unwrap();
            let edits = vec![
                s.propose(0..4, Edit::MaskWord),
                s.propose(start..start + 1, Edit::CapitalizeStart),
            ];
            assert_eq!(s.apply(edits), expected);
        }
    }

    #[test]
    fn cancelled_generation_cannot_edit_identical_retry() {
        let old = begin_submission("damn")
            .unwrap()
            .propose(0..4, Edit::MaskWord);
        assert_eq!(
            begin_submission("damn").unwrap().apply(vec![old]),
            Err(Error::InvalidSpan)
        );
    }

    #[test]
    fn conflicting_protected_partial_and_empty_edits_refuse() {
        for (source, range, edit, error) in [
            ("damn", 0..4, Edit::RemoveAside, Error::InvalidInput),
            ("refresh stale", 9..13, Edit::MaskWord, Error::InvalidSpan),
            (
                "explain `damn`",
                9..13,
                Edit::MaskWord,
                Error::ProtectedSpan,
            ),
            ("é cache", 0..1, Edit::RemoveAside, Error::InvalidSpan),
        ] {
            let s = begin_submission(source).unwrap();
            let proposal = s.propose(range, edit);
            assert_eq!(s.apply(vec![proposal]), Err(error));
        }
        let s = begin_submission("damn cache").unwrap();
        let edits = vec![
            s.propose(0..4, Edit::MaskWord),
            s.propose(0..5, Edit::RemoveAside),
        ];
        assert_eq!(s.apply(edits), Err(Error::InvalidSpan));
    }
}
