use crate::LabResult;
use candle_core::{DType, Device, Module, Tensor};
use candle_nn::{Linear, VarBuilder, linear};
use candle_transformers::models::bert::Config;
use savior::{ResearchEncoder, artifact_digest, window_ranges};
use serde_json::Value;
use std::{collections::BTreeMap, fs, path::Path};
use tokenizers::{
    Tokenizer, models::wordpiece::WordPiece, normalizers::bert::BertNormalizer,
    pre_tokenizers::bert::BertPreTokenizer,
};

pub type Logits = BTreeMap<String, Vec<Vec<f32>>>;

pub fn tokenizer(dir: &Path) -> LabResult<Tokenizer> {
    let vocab = dir.join("vocab.txt");
    if artifact_digest(&vocab)?
        != "07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3"
    {
        return Err("vocabulary_digest_mismatch".into());
    }
    let mut tokenizer =
        Tokenizer::new(WordPiece::from_file(vocab.to_str().ok_or("invalid_path")?).build()?);
    tokenizer.with_normalizer(Some(BertNormalizer::new(true, true, None, true)))?;
    tokenizer.with_pre_tokenizer(Some(BertPreTokenizer));
    Ok(tokenizer)
}

pub struct Encoder {
    bert: ResearchEncoder,
    heads: BTreeMap<String, Linear>,
}

impl Encoder {
    pub fn load(base: &Path, dir: &Path, name: &str) -> LabResult<Self> {
        let config = base.join("config.json");
        if artifact_digest(&config)?
            != "508e1f01aae55d73355cbdd82609be2f43ba5a0d3428837adbe56cf8391f8b39"
        {
            return Err("config_digest_mismatch".into());
        }
        let config: Config = serde_json::from_slice(&fs::read(config)?)?;
        let manifest: Value = serde_json::from_slice(&fs::read(dir.join("manifest.json"))?)?;
        let path = dir.join(format!("{name}.safetensors"));
        let weights = fs::read(path)?;
        use sha2::{Digest, Sha256};
        if manifest["artifacts"][name]["sha256"].as_str()
            != Some(&base16ct::lower::encode_string(&Sha256::digest(&weights)))
        {
            return Err("candidate_digest_mismatch".into());
        }
        let vb = VarBuilder::from_buffered_safetensors(weights, DType::F32, &Device::Cpu)?;
        let bert = ResearchEncoder::load(vb.pp("bert"), &config)?;
        let mut heads = BTreeMap::new();
        for (task, classes) in [("word", 2), ("context", 3)] {
            if name == task || name == "shared" {
                heads.insert(
                    task.to_owned(),
                    linear(config.hidden_size, classes, vb.pp("heads").pp(task))?,
                );
            }
        }
        Ok(Self { bert, heads })
    }

    pub fn forward(&self, ids: &[u32]) -> LabResult<Logits> {
        let mut outputs: Logits = self
            .heads
            .keys()
            .map(|key| (key.clone(), Vec::with_capacity(ids.len())))
            .collect();
        for range in window_ranges(ids.len()) {
            // The pinned uncased BERT vocabulary assigns 101/102 to CLS/SEP.
            let input: Vec<_> = std::iter::once(101)
                .chain(ids[range.clone()].iter().copied())
                .chain([102])
                .collect();
            let input = Tensor::new(input.as_slice(), &Device::Cpu)?.unsqueeze(0)?;
            let hidden = self
                .bert
                .forward(&input, &input.zeros_like()?, &input.ones_like()?)?
                .squeeze(0)?
                .narrow(0, 1, range.len())?;
            for (name, head) in &self.heads {
                let rows = head.forward(&hidden)?.to_vec2::<f32>()?;
                let dst = outputs.get_mut(name).ok_or("head_missing")?;
                for (index, row) in range.clone().zip(rows) {
                    if row.iter().any(|n| !n.is_finite()) {
                        return Err("invalid_logits".into());
                    }
                    if index == dst.len() {
                        dst.push(row);
                    } else if label(&dst[index]) != label(&row) {
                        return Err("ambiguous_window".into());
                    }
                }
            }
        }
        Ok(outputs)
    }
}

pub fn label(row: &[f32]) -> Option<usize> {
    let (index, best) = row.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1))?;
    let probability = 1.0 / row.iter().map(|v| (v - best).exp()).sum::<f32>();
    (probability >= 0.55).then_some(index)
}
