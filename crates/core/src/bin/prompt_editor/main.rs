//! Offline screen for the frozen synthetic prompt-editing corpus.
mod decode;
mod encoder;
use encoder::{Encoder, Logits, tokenizer};
use savior::{ModelDetector, ReplacementMode, artifact_digest, rewrite};
use serde::Serialize;
use serde_json::{Value, to_value};
use std::{fs, path::Path, time::Instant};
use tokenizers::Tokenizer;
type LabResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;
const FIXTURES: &str = include_str!("../../../../../tests/fixtures/prompt-editing.jsonl");
const BASE: &str = ".cache/models/prompt-edit-tiny";

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Output(String),
    Error(String),
}

#[derive(Serialize)]
struct Observation<T> {
    #[serde(flatten)]
    outcome: Outcome,
    proposals: Vec<T>,
}

#[derive(Serialize)]
struct ScreenReport {
    mode: String,
    scenario: String,
    load_ms: f64,
    rows: Vec<Value>,
    reference_max_logit_error: Option<f64>,
    qualified: bool,
}

enum Models {
    Shared(Encoder),
    Independent {
        word: Encoder,
        context: Encoder,
        parallel: bool,
    },
}

impl Models {
    fn load(dir: &Path, mode: &str) -> LabResult<Self> {
        let load = |name| Encoder::load(Path::new(BASE), dir, name);
        match mode {
            "shared" => Ok(Self::Shared(load("shared")?)),
            "separate" | "parallel" => Ok(Self::Independent {
                word: load("word")?,
                context: load("context")?,
                parallel: mode == "parallel",
            }),
            _ => Err("invalid_mode".into()),
        }
    }
    fn forward(&self, ids: &[u32]) -> LabResult<Logits> {
        match self {
            Self::Shared(model) => model.forward(ids),
            Self::Independent {
                word,
                context,
                parallel,
            } => {
                let (mut words, clauses) = if *parallel {
                    std::thread::scope(|s| -> LabResult<_> {
                        let w = s.spawn(|| word.forward(ids));
                        let c = context.forward(ids);
                        Ok((w.join().map_err(|_| "worker_failed")??, c?))
                    })?
                } else {
                    (word.forward(ids)?, context.forward(ids)?)
                };
                words.extend(clauses);
                Ok(words)
            }
        }
    }
}

fn compare_reference(
    dir: &Path,
    tokenizer: &Tokenizer,
    mode: &str,
    model: &Models,
) -> LabResult<f32> {
    let reference: Value = serde_json::from_slice(&fs::read(dir.join("reference.json"))?)?;
    let mut max_error = 0.0f32;
    for name in if mode == "shared" {
        vec!["shared"]
    } else {
        vec!["word", "context"]
    } {
        let row = &reference[name];
        let encoding = tokenizer.encode(row["text"].as_str().ok_or("invalid_reference")?, false)?;
        if to_value(encoding.get_offsets())? != row["offsets"] {
            return Err("offset_parity_failed".into());
        }
        let predictions = model.forward(encoding.get_ids())?;
        for (task, gold) in row["logits"].as_object().ok_or("invalid_reference")? {
            let gold: Vec<Vec<f32>> = serde_json::from_value(gold.clone())?;
            let actual = predictions.get(task).ok_or("missing_prediction")?;
            if gold.len() != actual.len() || gold.is_empty() {
                return Err("logit_shape_mismatch".into());
            }
            for (a, b) in gold.iter().zip(actual) {
                if a.len() != b.len() {
                    return Err("logit_shape_mismatch".into());
                }
                for (x, y) in a.iter().zip(b) {
                    max_error = max_error.max((x - y).abs());
                }
            }
        }
    }
    if max_error > 0.0001 {
        return Err(format!("logit_parity_failed: {max_error}").into());
    }
    Ok(max_error)
}

fn main() -> LabResult<()> {
    let mut args = std::env::args().skip(1);
    let mode = args
        .next()
        .ok_or("expected mode: baseline, separate, parallel or shared")?;
    let dir = args.next().ok_or("expected trained candidate directory")?;
    let dir = Path::new(&dir);
    let scenario = args.next().unwrap_or_else(|| "holdout".into());
    let repetitions: usize = args.next().map(|s| s.parse()).transpose()?.unwrap_or(1);
    if !(1..=1000).contains(&repetitions) || args.next().is_some() {
        return Err("invalid_arguments".into());
    }
    let start = Instant::now();
    let mut baseline = None;
    let mut candidate = None;
    if mode == "baseline" {
        baseline = Some(ModelDetector::load(".cache/models/mudes-en-base")?);
    } else {
        let manifest: Value = serde_json::from_slice(&fs::read(dir.join("manifest.json"))?)?;
        if manifest["corpus_sha256"]
            != artifact_digest(Path::new("tests/fixtures/prompt-editing.jsonl"))?
            || FIXTURES != fs::read_to_string("tests/fixtures/prompt-editing.jsonl")?
        {
            return Err("fixture_identity_mismatch".into());
        }
        candidate = Some((tokenizer(Path::new(BASE))?, Models::load(dir, &mode)?));
    }
    let load_ms = start.elapsed().as_secs_f64() * 1000.0;
    let fixtures: Vec<(String, String)> = match scenario.as_str() {
        "holdout" => FIXTURES
            .lines()
            .map(serde_json::from_str::<Value>)
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .filter(|r| r["split"] == "holdout")
            .map(|r| {
                Ok((
                    r["id"].as_str().ok_or("invalid_fixture")?.into(),
                    r["text"].as_str().ok_or("invalid_fixture")?.into(),
                ))
            })
            .collect::<LabResult<_>>()?,
        "short" | "window" | "ceiling" => vec![(
            scenario.clone(),
            match scenario.as_str() {
                "short" => "Refresh the stale cache.".into(),
                "window" => "a ".repeat(511),
                _ => "a ".repeat(20000),
            },
        )],
        _ => return Err("invalid_scenario".into()),
    };
    let mut rows = Vec::new();
    for (id, text) in fixtures {
        for _ in 0..repetitions {
            let start = Instant::now();
            let mut observed = if let Some(model) = &mut baseline {
                let threshold = model.threshold();
                match rewrite(model, &text, threshold, &ReplacementMode::Omit) {
                    Ok(r) => to_value(Observation {
                        outcome: Outcome::Output(r.text),
                        proposals: r.spans,
                    })?,
                    Err(e) => to_value(Outcome::Error(e.to_string()))?,
                }
            } else if let Some((tokenizer, model)) = &candidate {
                let submission = savior::editing::begin_submission(&text)?;
                let encoding = tokenizer.encode(submission.source(), false)?;
                if encoding.is_empty() || encoding.len() > 20000 {
                    to_value(Outcome::Error("invalid_input".into()))?
                } else {
                    match model.forward(encoding.get_ids()) {
                        Ok(logits) => {
                            to_value(decode::decode(submission, encoding.get_offsets(), &logits))?
                        }
                        Err(e) => to_value(Outcome::Error(e.to_string()))?,
                    }
                }
            } else {
                return Err("model_unavailable".into());
            };
            let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
            if scenario != "holdout" {
                let unchanged = observed["output"].as_str() == Some(&text);
                let fields = observed.as_object_mut().ok_or("invalid_result")?;
                fields.remove("output");
                fields.remove("proposals");
                fields.insert("unchanged".into(), unchanged.into());
            }
            observed["id"] = Value::from(id.as_str());
            observed["elapsed_ms"] = Value::from(elapsed_ms);
            rows.push(observed);
        }
    }
    let parity = if scenario == "holdout" {
        candidate
            .as_ref()
            .map(|(t, m)| compare_reference(dir, t, &mode, m))
            .transpose()?
    } else {
        None
    };
    println!(
        "{}",
        serde_json::to_string(&ScreenReport {
            mode,
            scenario,
            load_ms,
            rows,
            reference_max_logit_error: parity.map(f64::from),
            qualified: false,
        })?
    );
    Ok(())
}
