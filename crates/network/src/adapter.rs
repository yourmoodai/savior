use crate::{Error, Result, policy::Format};
use savior::{Detector, ReplacementMode, rewrite};
use serde::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::value::RawValue;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

pub struct Transformed {
    pub body: Vec<u8>,
    pub replacement_count: usize,
}

/// Only the selected JSON string token is serialized again; all other bytes survive exactly.
pub fn transform(
    body: &[u8],
    format: Format,
    detector: &mut impl Detector,
    threshold: f32,
    replacement: &ReplacementMode,
) -> Result<Transformed> {
    let source = std::str::from_utf8(body).map_err(|_| Error::Request)?;
    // Duplicate keys can make the gateway and provider interpret different prompts.
    let _: UniqueJson = serde_json::from_str(source).map_err(|_| Error::Request)?;
    let root: BTreeMap<String, &RawValue> =
        serde_json::from_str(source).map_err(|_| Error::Request)?;
    let prompt = match format {
        Format::OpenaiResponses => openai_prompt(&root)?,
        Format::AnthropicMessages => anthropic_prompt(&root)?,
        Format::MoodringCanary(case) => moodring_prompt(&root, source, case)?,
    };
    let text: String = serde_json::from_str(prompt.get()).map_err(|_| Error::Ambiguous)?;
    let pilot = matches!(format, Format::MoodringCanary(_));
    let result = rewrite(detector, &text, threshold, replacement).map_err(|error| {
        if pilot && error == savior::Error::ProtectedSpan {
            Error::ProtectedSpan
        } else {
            Error::Processing
        }
    })?;
    // Even a detector miss must withhold the protected fixture.
    if pilot
        && (text.starts_with("You `idiot`,")
            || result.text != text.replacen("You idiot,", "You colleague,", 1))
    {
        return Err(Error::Processing);
    }
    if result.replacement_count == 0 {
        return Ok(Transformed {
            body: body.to_vec(),
            replacement_count: 0,
        });
    }
    let start = prompt.get().as_ptr() as usize - source.as_ptr() as usize;
    let end = start + prompt.get().len();
    let encoded = serde_json::to_vec(&result.text).map_err(|_| Error::Processing)?;
    let mut output = Vec::with_capacity(body.len() + encoded.len());
    output.extend_from_slice(&body[..start]);
    output.extend_from_slice(&encoded);
    output.extend_from_slice(&body[end..]);
    Ok(Transformed {
        body: output,
        replacement_count: result.replacement_count,
    })
}

fn object(raw: &RawValue) -> Result<BTreeMap<String, &RawValue>> {
    serde_json::from_str(raw.get()).map_err(|_| Error::Ambiguous)
}

fn is_string(raw: &RawValue, expected: &str) -> bool {
    serde_json::from_str::<String>(raw.get()).is_ok_and(|value| value == expected)
}

fn openai_prompt<'a>(root: &BTreeMap<String, &'a RawValue>) -> Result<&'a RawValue> {
    let input = root.get("input").ok_or(Error::Ambiguous)?;
    if input.get().starts_with('"') {
        return Ok(input);
    }
    let items: Vec<&RawValue> = serde_json::from_str(input.get()).map_err(|_| Error::Ambiguous)?;
    let last = object(items.last().ok_or(Error::Ambiguous)?)?;
    if !last
        .get("role")
        .is_some_and(|value| is_string(value, "user"))
        || last
            .get("type")
            .is_some_and(|value| !is_string(value, "message"))
        || last
            .keys()
            .any(|key| !["role", "type", "content", "id", "status"].contains(&key.as_str()))
    {
        return Err(Error::Ambiguous);
    }
    text_content(last.get("content").ok_or(Error::Ambiguous)?, "input_text")
}

fn anthropic_prompt<'a>(root: &BTreeMap<String, &'a RawValue>) -> Result<&'a RawValue> {
    let messages = root.get("messages").ok_or(Error::Ambiguous)?;
    let items: Vec<&RawValue> =
        serde_json::from_str(messages.get()).map_err(|_| Error::Ambiguous)?;
    let last = object(items.last().ok_or(Error::Ambiguous)?)?;
    if !last
        .get("role")
        .is_some_and(|value| is_string(value, "user"))
        || last
            .keys()
            .any(|key| !["role", "content"].contains(&key.as_str()))
    {
        return Err(Error::Ambiguous);
    }
    text_content(last.get("content").ok_or(Error::Ambiguous)?, "text")
}

/// The pilot composer submits a known nonce. A reminder or unrelated draft cannot nominate a field.
fn moodring_prompt<'a>(
    root: &BTreeMap<String, &'a RawValue>,
    source: &str,
    case: [u8; 16],
) -> Result<&'a RawValue> {
    let messages: [&RawValue; 1] =
        serde_json::from_str(root.get("messages").ok_or(Error::Ambiguous)?.get())
            .map_err(|_| Error::Ambiguous)?;
    let message = object(messages[0])?;
    if message.len() != 2 || !message.get("role").is_some_and(|v| is_string(v, "user")) {
        return Err(Error::Ambiguous);
    }
    let blocks: [&RawValue; 5] =
        serde_json::from_str(message.get("content").ok_or(Error::Ambiguous)?.get())
            .map_err(|_| Error::Ambiguous)?;
    let hex = format!("{:032x}", u128::from_be_bytes(case));
    let id = format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    );
    // Decode escapes before counting: a second copy in metadata would survive the rewrite.
    let normalized = serde_json::from_str::<serde_json::Value>(source)
        .map_err(|_| Error::Request)?
        .to_string();
    if normalized.matches(&id).count() != 1 {
        return Err(Error::Ambiguous);
    }
    for (index, raw) in blocks.iter().enumerate() {
        let block = object(raw)?;
        if !block.get("type").is_some_and(|v| is_string(v, "text"))
            || block
                .keys()
                .any(|k| !["type", "text", "cache_control"].contains(&k.as_str()))
        {
            return Err(Error::Ambiguous);
        }
        let token = block.get("text").ok_or(Error::Ambiguous)?;
        let value: String = serde_json::from_str(token.get()).map_err(|_| Error::Ambiguous)?;
        if index == 4 {
            if ["idiot", "friend", "`idiot`"]
                .iter()
                .any(|word| value == format!("You {word}, keep café {id}."))
            {
                return Ok(token);
            }
        } else if value.trim().starts_with("<system-reminder>")
            && value.trim().ends_with("</system-reminder>")
            && !value.contains(&id)
        {
            continue;
        }
        return Err(Error::Ambiguous);
    }
    Err(Error::Ambiguous)
}

fn text_content<'a>(raw: &'a RawValue, text_type: &str) -> Result<&'a RawValue> {
    if raw.get().starts_with('"') {
        return Ok(raw);
    }
    let blocks: Vec<&RawValue> = serde_json::from_str(raw.get()).map_err(|_| Error::Ambiguous)?;
    // Multiple blocks can mix a prompt, pasted files, tool results, and host context.
    // Until a client-specific origin contract qualifies them, refuse that submission.
    if blocks.len() != 1 {
        return Err(Error::Ambiguous);
    }
    let block = object(blocks[0])?;
    if !block
        .get("type")
        .is_some_and(|value| is_string(value, text_type))
        || block
            .keys()
            .any(|key| !["type", "text", "cache_control"].contains(&key.as_str()))
    {
        return Err(Error::Ambiguous);
    }
    block.get("text").copied().ok_or(Error::Ambiguous)
}

struct UniqueJson;

impl<'de> Deserialize<'de> for UniqueJson {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct UniqueVisitor;
        impl<'de> Visitor<'de> for UniqueVisitor {
            type Value = UniqueJson;
            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("json without duplicate keys")
            }
            fn visit_map<M: MapAccess<'de>>(
                self,
                mut map: M,
            ) -> std::result::Result<Self::Value, M::Error> {
                let mut keys = BTreeSet::new();
                while let Some(key) = map.next_key::<String>()? {
                    if !keys.insert(key) {
                        return Err(de::Error::custom("duplicate_key"));
                    }
                    map.next_value::<UniqueJson>()?;
                }
                Ok(UniqueJson)
            }
            fn visit_seq<S: SeqAccess<'de>>(
                self,
                mut seq: S,
            ) -> std::result::Result<Self::Value, S::Error> {
                while seq.next_element::<UniqueJson>()?.is_some() {}
                Ok(UniqueJson)
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> std::result::Result<Self::Value, E> {
                Ok(UniqueJson)
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> std::result::Result<Self::Value, E> {
                Ok(UniqueJson)
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> std::result::Result<Self::Value, E> {
                Ok(UniqueJson)
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> std::result::Result<Self::Value, E> {
                Ok(UniqueJson)
            }
            fn visit_str<E: de::Error>(self, _: &str) -> std::result::Result<Self::Value, E> {
                Ok(UniqueJson)
            }
            fn visit_unit<E: de::Error>(self) -> std::result::Result<Self::Value, E> {
                Ok(UniqueJson)
            }
        }
        deserializer.deserialize_any(UniqueVisitor)
    }
}
