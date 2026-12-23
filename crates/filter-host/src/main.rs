mod abi;
mod worker;

use savior::{Detector, Error, MAX_TEXT_BYTES, ReplacementMode, Span};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

const RESPONSE_LIMIT: usize = 8 * 1024 * 1024; // 8 MiB
fn read_frame(mut reader: impl Read, limit: usize) -> Result<Vec<u8>, ()> {
    let mut header = [0; 4];
    reader.read_exact(&mut header).map_err(|_| ())?;
    let size = u32::from_le_bytes(header) as usize;
    if size > limit {
        return Err(());
    }
    let mut data = vec![0; size];
    reader.read_exact(&mut data).map_err(|_| ())?;
    if reader.read(&mut [0]).map_err(|_| ())? != 0 {
        return Err(());
    }
    Ok(data)
}
fn write_frame(mut writer: impl Write, bytes: &[u8]) -> Result<(), ()> {
    writer
        .write_all(&(bytes.len() as u32).to_le_bytes())
        .map_err(|_| ())?;
    writer.write_all(bytes).map_err(|_| ())
}
fn digest(path: &Path) -> Result<String, ()> {
    let mut file = fs::File::open(path).map_err(|_| ())?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536]; // 64 KiB
    loop {
        let size = file.read(&mut buffer).map_err(|_| ())?;
        if size == 0 {
            break;
        }
        hash.update(&buffer[..size]);
    }
    Ok(base16ct::lower::encode_string(&hash.finalize()))
}

#[derive(Clone, Copy)]
#[repr(u32)]
enum Capability {
    Spans = 1,
    MaskWord = 2,
}

// The parent owns the snapshot so timeout and worker exit also clean it up.
// The loader never receives the caller-controlled source path.
struct Snapshot {
    #[cfg(windows)]
    _guard: fs::File,
    _directory: tempfile::TempDir,
    path: PathBuf,
}

impl Snapshot {
    fn create(source: &Path) -> io::Result<Self> {
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let directory = builder.prefix("savior-").tempdir()?;
        let path = directory
            .path()
            .join(format!("filter.{}", env::consts::DLL_EXTENSION));
        let input = fs::File::open(source)?;
        let size = input.metadata()?.len();
        {
            let mut output = fs::File::create_new(&path)?;
            if io::copy(&mut input.take(size), &mut output)? != size {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o400))?;
            fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500))?;
        }
        #[cfg(windows)]
        let guard = {
            use std::os::windows::fs::OpenOptionsExt;
            const GENERIC_READ: u32 = 0x8000_0000;
            const FILE_SHARE_READ: u32 = 1;
            fs::File::options()
                .access_mode(GENERIC_READ)
                .share_mode(FILE_SHARE_READ)
                .open(&path)?
        };
        Ok(Self {
            #[cfg(windows)]
            _guard: guard,
            _directory: directory,
            path,
        })
    }
}

impl Drop for Snapshot {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(self._directory.path(), fs::Permissions::from_mode(0o700));
        }
    }
}

struct Extension {
    capability: Capability,
    path: PathBuf,
    hash: String,
}
impl Detector for Extension {
    fn detect(&mut self, text: &str) -> savior::Result<Vec<Span>> {
        savior::validate_text(text)?;
        let snapshot = Snapshot::create(&self.path).map_err(|_| Error::ModelUnavailable)?;
        let mut command = Command::new(env::current_exe().map_err(|_| Error::ModelUnavailable)?);
        command.env_clear();
        #[cfg(windows)]
        if let Some(root) = env::var_os("SystemRoot") {
            command.env("SystemRoot", root);
        }
        let mut child = command
            .arg(match self.capability {
                Capability::Spans => "worker",
                Capability::MaskWord => "mask-worker",
            })
            .arg(&snapshot.path)
            .arg(&self.hash)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| Error::ModelUnavailable)?;
        let input = child.stdin.take().ok_or(Error::InferenceFailed)?;
        let output = child.stdout.take().ok_or(Error::InferenceFailed)?;
        let bytes = text.as_bytes().to_owned();
        let (send, recv) = mpsc::channel();
        thread::spawn(move || {
            let result =
                write_frame(input, &bytes).and_then(|_| read_frame(output, RESPONSE_LIMIT));
            let _ = send.send(result);
        });
        // Apply one deadline even if the library never reads stdin or hangs on unload.
        let start = std::time::Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if start.elapsed() < Duration::from_secs(5) => {
                    thread::sleep(Duration::from_millis(1))
                }
                other => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(if other.is_err() {
                        Error::InferenceFailed
                    } else {
                        Error::Timeout
                    });
                }
            }
        };
        if !status.success() {
            return Err(Error::InferenceFailed);
        }
        let data = recv
            .recv_timeout(Duration::from_secs(5).saturating_sub(start.elapsed()))
            .map_err(|_| Error::Timeout)?
            .map_err(|_| Error::InferenceFailed)?;
        let spans: Vec<Span> = serde_json::from_slice(&data).map_err(|_| Error::InvalidSpan)?;
        if spans.iter().any(|s| {
            s.start >= s.end
                || text.get(s.start..s.end).is_none()
                || !(0.0..=1.0).contains(&s.score)
        }) {
            return Err(Error::InvalidSpan);
        }
        Ok(spans)
    }
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    version: u32,
    text: String,
}
fn mask_words(text: &str, mut spans: Vec<Span>) -> savior::Result<savior::RewriteResult> {
    use savior::editing::{Edit, begin_submission};
    let submission = begin_submission(text)?;
    spans.sort_unstable_by_key(|s| s.start);
    if spans.len() > MAX_TEXT_BYTES
        || spans.windows(2).any(|s| s[0].end > s[1].start)
        || spans.iter().any(|s| s.score != 1.0)
    {
        return Err(Error::InvalidSpan);
    }
    // The general rewrite path coalesces adjacent words. A word mask must
    // preserve every intervening byte, including tabs and repeated spaces.
    let proposals = spans
        .iter()
        .map(|s| submission.propose(s.start..s.end, Edit::MaskWord))
        .collect();
    Ok(savior::RewriteResult {
        text: submission.apply(proposals)?,
        replacement_count: spans.len(),
        spans,
    })
}

fn run() -> Result<(), &'static str> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let mode = args
        .first()
        .and_then(|s| s.to_str())
        .ok_or("invalid_command")?;
    let path = Path::new(args.get(1).ok_or("missing_filter")?);
    if !path.is_absolute()
        || !path.is_file()
        || path.extension() != Some(env::consts::DLL_EXTENSION.as_ref())
    {
        return Err("invalid_library");
    }
    let path = path.canonicalize().map_err(|_| "invalid_library")?;
    let hash = digest(&path).map_err(|_| "invalid_library")?;
    let capability = match (mode, args.len()) {
        ("development", 2) => Capability::Spans,
        ("development", 3) if args[2] == "mask-word" => Capability::MaskWord,
        ("staging", 3) if args[2].to_str() == Some(&hash) => Capability::Spans,
        ("staging", 4) if args[2].to_str() == Some(&hash) && args[3] == "mask-word" => {
            Capability::MaskWord
        }
        ("worker", 3) if args[2].to_str() == Some(&hash) => {
            return worker::run(&path, Capability::Spans).map_err(|_| "worker_failed");
        }
        ("mask-worker", 3) if args[2].to_str() == Some(&hash) => {
            return worker::run(&path, Capability::MaskWord).map_err(|_| "worker_failed");
        }
        _ => return Err("invalid_mode_or_digest"),
    };
    if mode == "development" {
        eprintln!("warning: local native code can access your data. use only trusted filters");
    }
    let mut input = Vec::new();
    io::stdin()
        .lock()
        .take((MAX_TEXT_BYTES * 8 + 1) as u64)
        .read_to_end(&mut input)
        .map_err(|_| "invalid_request")?;
    if input.len() > MAX_TEXT_BYTES * 8 {
        return Err("invalid_request");
    }
    let request: Request = serde_json::from_slice(&input).map_err(|_| "invalid_request")?;
    if request.version != 1 {
        return Err("invalid_request");
    }
    let mut detector = Extension {
        path,
        hash,
        capability,
    };
    let result = match capability {
        Capability::Spans => {
            let replacement = ReplacementMode::new(None, None).map_err(|_| "invalid_options")?;
            savior::rewrite(&mut detector, &request.text, 0.5, &replacement)
        }
        Capability::MaskWord => detector
            .detect(&request.text)
            .and_then(|spans| mask_words(&request.text, spans)),
    }
    .map_err(|err| match err {
        Error::Timeout => "processing_timeout",
        Error::ProtectedSpan => "protected_span_detected",
        _ => "filter_refused",
    })?;
    println!(
        "{}",
        serde_json::json!({"version":1,"status":if result.replacement_count==0{"unchanged"}else{"rewritten"},"text":result.text,"replacement_count":result.replacement_count})
    );
    Ok(())
}
fn main() {
    if let Err(code) = run() {
        println!(
            "{}",
            serde_json::json!({"version":1,"status":"error","code":code})
        );
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn word_masks_are_source_relative_and_atomic() {
        let span = |start, end| Span {
            start,
            end,
            score: 1.0,
        };
        let text = "🙂 damn\tdamn!";
        let result = mask_words(text, vec![span(10, 14), span(5, 9)]).unwrap();
        assert_eq!(result.text, "🙂 @#$%!\t@#$%!!");
        assert_eq!(result.replacement_count, 2);
        for spans in [
            vec![span(5, 8)],
            vec![span(5, 9), span(5, 9)],
            vec![span(5, 9), span(7, 14)],
        ] {
            assert!(mask_words(text, spans).is_err());
        }
        assert!(mask_words("`damn`", vec![span(1, 5)]).is_err());
        assert_eq!(mask_words(text, vec![]).unwrap().text, text);
    }
    #[test]
    fn snapshot_survives_source_replacement_and_cleans_up() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("input");
        fs::write(&source, b"verified").unwrap();
        let hash = digest(&source).unwrap();
        let pinned = Snapshot::create(&source).unwrap();
        let path = pinned.path.clone();
        fs::write(&source, b"modified").unwrap();
        fs::remove_file(&source).unwrap();
        fs::write(&source, b"replacement").unwrap();
        assert_eq!(digest(&path).unwrap(), hash);
        assert_ne!(digest(&source).unwrap(), hash);
        drop(pinned);
        assert!(!path.exists());
    }
    #[test]
    fn exact_frames_only() {
        let mut packet = Vec::new();
        write_frame(&mut packet, b"abc").unwrap();
        assert_eq!(read_frame(packet.as_slice(), 3).unwrap(), b"abc");
        assert!(read_frame(packet.as_slice(), 2).is_err());
        assert!(read_frame(&packet[..6], 3).is_err());
        packet.push(0);
        assert!(read_frame(packet.as_slice(), 3).is_err());
    }
}
