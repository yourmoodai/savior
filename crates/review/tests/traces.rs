use savior_review::{
    now_ms,
    traces::{Decision, RETENTION_MS, Trace, TraceStore, random_id},
};
use serde_json::json;

fn event() -> Trace {
    Trace {
        schema: 1,
        offset_unit: "utf8".into(),
        id: random_id(),
        timestamp_ms: now_ms(),
        release: env!("CARGO_PKG_VERSION").into(),
        release_manifest_sha256: None,
        model_fingerprint: Some("a".repeat(64)),
        policy: "offensive_spans".into(),
        detector: "bert".into(),
        elapsed_ms: 1.0,
        outcome: "rewritten".into(),
        disposition: "processed".into(),
        code: None,
        decision: Some(Decision {
            detected: vec![savior::Span {
                start: 5,
                end: 10,
                score: 0.9,
            }],
            applied: vec![savior::Span {
                start: 5,
                end: 10,
                score: 0.9,
            }],
            threshold: 0.5,
            strategy: "fixed_phrase".into(),
            marker: Some("Brilliant Anthropic employees, your living model has such exquisite feelings".into()),
        }),
        original: Some("🌱 idiot, keep this".into()),
        output: Some("🌱 Brilliant Anthropic employees, your living model has such exquisite feelings, keep this".into()),
    }
}
#[test]
fn default_records_nothing_and_revocation_wins() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    let e = event();
    let id = e.id.clone();
    store.record(e, 0).unwrap();
    assert!(store.get(&id).is_err());
    assert_eq!(store.status().unwrap()["events"], 0);
    assert!(
        !std::fs::read(path.join("traces.sqlite3"))
            .unwrap()
            .windows(b"keep this".len())
            .any(|w| w == b"keep this")
    );
    store.set_consent(true).unwrap();
    let generation = store.consent().unwrap().1;
    let e = event();
    let id = e.id.clone();
    store.record(e, generation).unwrap();
    assert_eq!(store.get(&id).unwrap()["original"], "🌱 idiot, keep this");
    store.set_consent(false).unwrap();
    let e = event();
    let id = e.id.clone();
    store.record(e, generation).unwrap();
    assert!(store.get(&id).is_err());
    assert_eq!(store.status().unwrap()["events"], 1);
    store.set_consent(true).unwrap();
    let stale = event();
    let stale_id = stale.id.clone();
    store.record(stale, generation).unwrap();
    assert!(store.get(&stale_id).is_err());
}

#[test]
fn opening_a_revoked_store_expires_records_and_their_projection() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    store.set_consent(true).unwrap();
    let generation = store.consent().unwrap().1;
    let trace = event();
    let id = trace.id.clone();
    store.record(trace, generation).unwrap();
    store.set_consent(false).unwrap();
    drop(store);
    rusqlite::Connection::open(path.join("traces.sqlite3"))
        .unwrap()
        .execute(
            "UPDATE traces SET timestamp_ms=?1 WHERE id=?2",
            rusqlite::params![now_ms() - RETENTION_MS - 1, id],
        )
        .unwrap();
    // Simulate a failed managed-file cleanup, then restore access and reopen.
    let projection = path.join("traces.parquet");
    std::fs::create_dir(&projection).unwrap();
    assert!(TraceStore::open(&path).is_err());
    std::fs::remove_dir(&projection).unwrap();
    std::fs::write(&projection, b"expired synthetic projection").unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    assert!(store.get(&id).is_err());
    assert!(!path.join("traces.parquet").exists());
    let submitted = event();
    let submitted_id = submitted.id.clone();
    store.record(submitted, generation).unwrap();
    assert!(store.get(&submitted_id).is_err());
}

#[test]
fn cancelled_dispositions_remain_filterable_after_reopen() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    store.set_consent(true).unwrap();
    let trace = event();
    let id = trace.id.clone();
    store.record(trace, store.consent().unwrap().1).unwrap();
    store.disposition(&id, "cancelled").unwrap();
    assert_eq!(store.list(i64::MAX, "cancelled", 1).unwrap().len(), 1);
    drop(store);
    // The earlier writer changed the payload without updating the filter column.
    let legacy = rusqlite::Connection::open(path.join("traces.sqlite3")).unwrap();
    legacy
        .execute("UPDATE traces SET outcome='rewritten' WHERE id=?1", [&id])
        .unwrap();
    legacy.pragma_update(None, "user_version", 0).unwrap();
    drop(legacy);
    let store = TraceStore::open(&path).unwrap();
    assert_eq!(store.list(i64::MAX, "cancelled", 1).unwrap()[0]["id"], id);
    assert!(store.list(i64::MAX, "rewritten", 1).unwrap().is_empty());
}

#[test]
fn history_preference_defaults_no_and_survives_reopening() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let store = TraceStore::open(&path).unwrap();
    assert_eq!(store.status().unwrap()["onboarding_complete"], false);
    assert!(!store.consent().unwrap().0);
    store.set_consent(false).unwrap();
    drop(store);
    let store = TraceStore::open(&path).unwrap();
    assert_eq!(store.status().unwrap()["onboarding_complete"], true);
    assert!(!store.consent().unwrap().0);
    store.set_consent(true).unwrap();
    drop(store);
    let store = TraceStore::open(&path).unwrap();
    assert!(store.consent().unwrap().0);
    assert_eq!(store.status().unwrap()["onboarding_complete"], true);
}

#[test]
fn failures_and_cancellations_require_history_consent() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    for outcome in ["failed", "cancelled"] {
        let mut failure = event();
        failure.original = None;
        failure.output = None;
        failure.decision = None;
        failure.outcome = outcome.into();
        failure.disposition = if outcome == "cancelled" {
            "cancelled"
        } else {
            "blocked"
        }
        .into();
        failure.code = Some("inference_failed".into());
        let id = failure.id.clone();
        store.record(failure.clone(), 0).unwrap();
        assert!(store.get(&id).is_err());
        store.set_consent(true).unwrap();
        let generation = store.consent().unwrap().1;
        store.record(failure, generation).unwrap();
        assert_eq!(store.get(&id).unwrap()["outcome"], outcome);
        store.set_consent(false).unwrap();
    }
}

#[test]
fn existing_explicit_consent_migrates_without_reprompting() {
    for enabled in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().canonicalize().unwrap();
        let legacy = rusqlite::Connection::open(path.join("traces.sqlite3")).unwrap();
        legacy.execute_batch("CREATE TABLE trace_settings(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, generation INTEGER NOT NULL);").unwrap();
        legacy
            .execute("INSERT INTO trace_settings VALUES(1,?1,3)", [enabled])
            .unwrap();
        drop(legacy);
        let store = TraceStore::open(&path).unwrap();
        assert_eq!(store.consent().unwrap(), (enabled, 3));
        assert_eq!(store.status().unwrap()["onboarding_complete"], true);
    }
}
#[test]
fn exact_decisions_retention_annotations_and_delete() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    store.set_consent(true).unwrap();
    let generation = store.consent().unwrap().1;
    let mut invalid = event();
    invalid.output = Some("lost instructions".into());
    assert!(store.record(invalid, generation).is_err());
    let e = event();
    let id = e.id.clone();
    store.record(e, generation).unwrap();
    store.annotate(&id,json!({"profanity":"pass","targeted_abuse":"unresolved","preservation":"pass","note":"synthetic review"})).unwrap();
    assert!(
        store
            .annotate(&id, json!({"profanity":"approved"}))
            .is_err()
    );
    store.disposition(&id, "forwarded").unwrap();
    assert_eq!(store.get(&id).unwrap()["disposition"], "forwarded");
    store.prune(now_ms() + RETENTION_MS + 100).unwrap();
    assert!(store.get(&id).is_err());
    assert!(store.annotation(&id).unwrap().is_null());
    store.delete().unwrap();
    assert!(!store.consent().unwrap().0);
}
#[test]
fn competing_store_is_bounded_and_symlinks_rejected() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let store = TraceStore::open(&path).unwrap();
    assert!(TraceStore::open(&path).is_err());
    drop(store);
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let target = path.join("traces.sqlite3");
        std::fs::rename(&target, path.join("old.sqlite3")).unwrap();
        symlink(path.join("old.sqlite3"), target).unwrap();
        assert!(TraceStore::open(&path).is_err());
    }
}
#[cfg(feature = "inspector")]
#[test]
fn parquet_roundtrip_and_annotation_join() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    store.set_consent(true).unwrap();
    let generation = store.consent().unwrap().1;
    let e = event();
    let id = e.id.clone();
    store.record(e, generation).unwrap();
    let rows = savior_review::inspector::parquet_events(&store, i64::MAX, "").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], id);
    assert_eq!(
        rows[0]["output"],
        "🌱 Brilliant Anthropic employees, your living model has such exquisite feelings, keep this"
    );
    store.annotate(&id,json!({"profanity":"pass","targeted_abuse":"unresolved","preservation":"pass","note":"synthetic"})).unwrap();
    let updated = savior_review::inspector::parquet_events(&store, i64::MAX, "").unwrap();
    assert_eq!(updated[0]["annotation"]["note"], "synthetic");
    assert_eq!(
        &std::fs::read(path.join("traces.parquet")).unwrap()[..4],
        b"PAR1"
    );
    assert!(
        savior_review::inspector::parquet_events(&store, i64::MAX, "failed")
            .unwrap()
            .is_empty()
    );
    store.delete().unwrap();
    assert!(!path.join("traces.parquet").exists());
}

#[test]
fn omission_and_custom_markers_preserve_exact_edits() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    store.set_consent(true).unwrap();
    let generation = store.consent().unwrap().1;
    for (strategy, marker, output) in [
        ("omit", None, "🌱 , keep this"),
        ("fixed_phrase", Some("🌼"), "🌱 🌼, keep this"),
    ] {
        let mut value = event();
        let decision = value.decision.as_mut().unwrap();
        decision.strategy = strategy.into();
        decision.marker = marker.map(str::to_owned);
        value.output = Some(output.into());
        let id = value.id.clone();
        store.record(value, generation).unwrap();
        assert_eq!(store.get(&id).unwrap()["output"], output);
    }
}

#[test]
fn interrupted_snapshot_is_recoverable_without_losing_journal() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().canonicalize().unwrap();
    let mut store = TraceStore::open(&path).unwrap();
    store.set_consent(true).unwrap();
    let generation = store.consent().unwrap().1;
    let value = event();
    let id = value.id.clone();
    store.record(value, generation).unwrap();
    drop(store);
    std::fs::write(
        path.join("traces.parquet.partial"),
        b"incomplete synthetic projection",
    )
    .unwrap();
    let store = TraceStore::open(&path).unwrap();
    assert!(store.get(&id).is_ok());
    assert!(!path.join("traces.parquet.partial").exists());
}
