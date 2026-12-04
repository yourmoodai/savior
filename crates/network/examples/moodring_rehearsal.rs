//! Loopback-only transport fixture for the real composer rehearsal.
use savior::{Detector, Policy as DetectionPolicy, ReplacementMode, RuntimeDetector, Span};
use savior_network::{
    certificate::Authority,
    gateway::{Gateway, RewriteWorker, Transformer},
    policy::{Destination, Format, Policy, Submission},
};
use std::{path::PathBuf, sync::Arc};
use tokio::net::TcpListener;

struct FailedDetector;

impl Detector for FailedDetector {
    fn detect(&mut self, _: &str) -> savior::Result<Vec<Span>> {
        Err(savior::Error::InferenceFailed)
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [directory, port, case, fault] = args.as_slice() else {
        return Err("invalid_fixture_arguments".into());
    };
    let directory = PathBuf::from(directory);
    let nonce = u128::from_str_radix(&case.replace('-', ""), 16)?.to_be_bytes();
    let replacement = ReplacementMode::new(Some("fixed_phrase"), Some("colleague".into()))?;
    let worker: Arc<dyn Transformer> = match fault.as_str() {
        "detector-failure" => Arc::new(RewriteWorker::new(FailedDetector, 0.5, replacement)?),
        "none" | "untrusted" => {
            let model = RuntimeDetector::load(
                std::env::var("SAVIOR_MODEL_DIR")?,
                "bert",
                DetectionPolicy::OffensiveSpans,
                Default::default(),
            )?;
            let threshold = model.threshold();
            Arc::new(RewriteWorker::new(model, threshold, replacement)?)
        }
        _ => return Err("unknown_fixture_fault".into()),
    };
    let (authority, _) = Authority::generate()?;
    std::fs::write(directory.join("client-ca.pem"), authority.pem())?;
    use rustls::pki_types::{CertificateDer, pem::PemObject};
    let mut roots = rustls::RootCertStore::empty();
    if fault != "untrusted" {
        roots.add(CertificateDer::from_pem_file(directory.join("cert.pem"))?)?;
    }
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let listen = listener.local_addr()?;
    let policy = Policy {
        version: 1,
        listen,
        native_listen: None,
        destinations: vec![Destination {
            host: "localhost".into(),
            port: port.parse()?,
            submissions: vec![Submission {
                path: "/v1/messages".into(),
                format: Format::MoodringCanary(nonce),
            }],
        }],
        max_body_bytes: 8388608, // 8 MiB
        timeout_ms: 30000,
        max_connections: 8,
    };
    let gateway = Gateway::new(policy, &authority, worker, roots)?;
    println!("{}", listen.port());
    gateway.serve(listener).await?;
    Ok(())
}
