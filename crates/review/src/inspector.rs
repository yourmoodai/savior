//! Loopback-only inspection; no caller-supplied SQL or filesystem paths.
use crate::{
    ReviewResult, now_ms,
    traces::{TraceStore, private_directory, random_id, state_directory},
};
use duckdb::{Connection, params};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tiny_http::{Header, Method, Response, Server};

fn query<T>(value: duckdb::Result<T>) -> ReviewResult<T> {
    value.map_err(|_| "trace_query_failed".into())
}
fn literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}
fn engine(directory: &Path) -> ReviewResult<Connection> {
    let connection = query(Connection::open_in_memory())?;
    query(connection.execute_batch(&format!("SET autoinstall_known_extensions=false; SET autoload_known_extensions=false; SET allow_unsigned_extensions=false; SET allow_community_extensions=false; SET threads=1; SET memory_limit='128MB'; SET max_temp_directory_size='0B'; SET allowed_directories=[{}]; SET enable_external_access=false; SET lock_configuration=true;", literal(directory.to_str().ok_or("invalid_state_path")?))))?;
    Ok(connection)
}

pub fn snapshot(store: &TraceStore) -> ReviewResult<()> {
    store.prune(now_ms())?;
    let revision: i64 = store
        .connection
        .query_row(
            "SELECT revision FROM projection_state WHERE id=1",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "trace_store_unavailable")?;
    let revision_path = store.directory.join("traces.parquet.revision");
    let destination = store.directory.join("traces.parquet");
    for path in [&revision_path, &destination] {
        if path.is_symlink() {
            return Err("unsafe_state_path".into());
        }
    }
    if destination.is_file()
        && fs::read_to_string(&revision_path).ok().as_deref() == Some(&revision.to_string())
    {
        return Ok(());
    }
    let connection = engine(&store.directory)?;
    query(connection.execute_batch("CREATE TABLE events(schema INTEGER,id VARCHAR,timestamp_ms BIGINT,outcome VARCHAR,event VARCHAR,annotation VARCHAR)"))?;
    let mut statement=store.connection.prepare("SELECT t.id,t.timestamp_ms,t.outcome,t.event,a.body FROM traces t LEFT JOIN annotations a ON a.id=t.id ORDER BY t.timestamp_ms").map_err(|_|"trace_store_unavailable")?;
    let mut rows = statement.query([]).map_err(|_| "trace_store_unavailable")?;
    let mut appender = query(connection.appender("events"))?;
    while let Some(row) = rows.next().map_err(|_| "trace_store_unavailable")? {
        let id: String = row.get(0).map_err(|_| "invalid_trace")?;
        let time: i64 = row.get(1).map_err(|_| "invalid_trace")?;
        let outcome: String = row.get(2).map_err(|_| "invalid_trace")?;
        let event: String = row.get(3).map_err(|_| "invalid_trace")?;
        let annotation: Option<String> = row.get(4).map_err(|_| "invalid_trace")?;
        query(appender.append_row(params![1, id, time, outcome, event, annotation]))?;
    }
    query(appender.flush())?;
    drop(appender);
    let partial = store.directory.join("traces.parquet.partial");
    if partial.exists() || partial.is_symlink() {
        return Err("trace_snapshot_busy".into());
    }
    // Reserve a private regular file before DuckDB writes its bounded snapshot.
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(&partial).map_err(|_| "trace_snapshot_busy")?;
    let result = query(connection.execute_batch(&format!(
        "COPY events TO {} (FORMAT PARQUET, COMPRESSION ZSTD)",
        literal(partial.to_str().ok_or("invalid_state_path")?)
    )));
    if result.is_err() {
        let _ = fs::remove_file(&partial);
        return result;
    }
    // Windows requires write access to flush the completed snapshot to disk.
    fs::OpenOptions::new()
        .write(true)
        .open(&partial)
        .and_then(|f| f.sync_all())
        .map_err(|_| "trace_store_unavailable")?;
    let destination = store.directory.join("traces.parquet");
    if destination.is_symlink() {
        return Err("unsafe_state_path".into());
    }
    fs::rename(partial, destination).map_err(|_| "trace_store_unavailable")?;
    let mut options = fs::OpenOptions::new();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut marker = options
        .open(revision_path)
        .map_err(|_| "trace_store_unavailable")?;
    marker
        .write_all(revision.to_string().as_bytes())
        .and_then(|_| marker.sync_all())
        .map_err(|_| "trace_store_unavailable")?;
    Ok(())
}

pub fn parquet_events(store: &TraceStore, before: i64, outcome: &str) -> ReviewResult<Vec<Value>> {
    parquet_page(store, before, "", outcome)
}
pub fn parquet_page(
    store: &TraceStore,
    before: i64,
    after_id: &str,
    outcome: &str,
) -> ReviewResult<Vec<Value>> {
    snapshot(store)?;
    let connection = engine(&store.directory)?;
    let mut statement=query(connection.prepare("SELECT event,annotation FROM read_parquet(?1) WHERE (timestamp_ms < ?2 OR (timestamp_ms=?2 AND id>?4)) AND (?3='' OR outcome=?3) ORDER BY timestamp_ms DESC,id LIMIT 100"))?;
    let rows = query(statement.query_map(
        params![
            store.directory.join("traces.parquet").to_str(),
            before,
            outcome,
            after_id
        ],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
    ))?;
    rows.map(|row| {
        let (event, annotation) = query(row)?;
        let mut value: Value = serde_json::from_str(&event).map_err(|_| "invalid_trace")?;
        value["annotation"] = annotation
            .map(|a| serde_json::from_str(&a).unwrap_or(Value::Null))
            .unwrap_or(Value::Null);
        Ok(value)
    })
    .collect()
}

pub fn command(args: &[String]) -> ReviewResult<()> {
    if let [command, id, disposition] = args
        && command == "live"
    {
        if !crate::observation::valid_id(id)
            || ![
                "failed",
                "forwarded",
                "forwarding_unknown",
                "blocked",
                "cancelled",
            ]
            .contains(&disposition.as_str())
        {
            return Err("invalid_request".into());
        }
        if disposition == "failed" {
            let trace = crate::traces::Trace {
                schema: 1,
                offset_unit: "utf8".into(),
                id: id.clone(),
                timestamp_ms: now_ms(),
                release: env!("CARGO_PKG_VERSION").into(),
                release_manifest_sha256: None,
                model_fingerprint: None,
                policy: "unavailable".into(),
                detector: "unavailable".into(),
                elapsed_ms: 0.0,
                outcome: "failed".into(),
                disposition: "blocked".into(),
                code: Some("adapter_failed".into()),
                decision: None,
                original: None,
                output: None,
            };
            crate::observation::publish(id, "completed", json!({"trace":trace}));
        } else {
            crate::observation::publish(id, "delivery", json!({"disposition":disposition}));
        }
        println!("{}", json!({"published":true}));
        return Ok(());
    }
    let directory = state_directory()?;
    if let [command] = args {
        let preference = match command.as_str() {
            "enable" => Some(true),
            "disable" => Some(false),
            "status" => None,
            _ => return trace_command(&directory, args),
        };
        println!(
            "{}",
            TraceStore::recording_settings(&directory, preference)?
        );
        return Ok(());
    }
    trace_command(&directory, args)
}

fn trace_command(directory: &Path, args: &[String]) -> ReviewResult<()> {
    let store = TraceStore::open(directory)?;
    store.prune(now_ms())?;
    let value = match args {
        [command, _, _] if command == "failure" => json!({"recorded":false}),
        [command, code, state, generation]
            if command == "failure" && ["cancelled", "blocked"].contains(&state.as_str()) =>
        {
            drop(store);
            let generation = generation
                .parse::<i64>()
                .map_err(|_| "invalid_generation")?;
            let id = crate::traces::record_failure(code, state == "cancelled", generation)?;
            let value = match id {
                Some(id) => json!({"recorded":true,"trace_id":id}),
                None => json!({"recorded":false}),
            };
            println!("{value}");
            return Ok(());
        }
        [command] if command == "delete" => {
            store.delete()?;
            json!({"deleted":true,"recoverable":false})
        }
        [command, id, disposition] if command == "disposition" => {
            store.disposition(id, disposition)?;
            json!({"recorded":true})
        }
        [command, path] if command == "export" => {
            let target = Path::new(path);
            if !target.is_absolute() || target.exists() {
                return Err("invalid_export_path".into());
            }
            let parent = target.parent().ok_or("invalid_export_path")?;
            if !parent.is_dir() || parent.is_symlink() {
                return Err("invalid_export_path".into());
            }
            snapshot(&store)?;
            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut output = options.open(target).map_err(|_| "export_failed")?;
            #[cfg(windows)]
            crate::windows::protect_directory(target)?;
            let mut input = fs::File::open(store.directory.join("traces.parquet"))
                .map_err(|_| "export_failed")?;
            std::io::copy(&mut input, &mut output).map_err(|_| "export_failed")?;
            output
                .flush()
                .and_then(|_| output.sync_all())
                .map_err(|_| "export_failed")?;
            json!({"exported":true,"sensitive":true,"retention":"user_managed"})
        }
        _ => return Err("invalid_command".into()),
    };
    println!("{value}");
    Ok(())
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name, value).expect("static valid header")
}
pub fn serve() -> ReviewResult<()> {
    let directory = state_directory()?;
    private_directory(&directory)?;
    let mut listener =
        crate::live::platform::Listener::bind_named(&crate::store::profile_dir()?, "view")?;
    let session = Arc::new(Mutex::new(crate::observation::session::Session::default()));
    let incoming = session.clone();
    std::thread::spawn(move || {
        loop {
            match listener.accept() {
                Ok(Some(mut stream)) => {
                    let mut session = match crate::observation::receive(&mut stream) {
                        Ok(event) => {
                            let _ = incoming.lock().unwrap().apply(event);
                            continue;
                        }
                        Err(_) => incoming.lock().unwrap(),
                    };
                    session.dropped += 1;
                    session.sequence += 1;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(2)),
                Err(_) => break,
            }
        }
    });
    let streams = Arc::new(AtomicUsize::new(0));
    let server = Server::http("127.0.0.1:0").map_err(|_| "inspector_unavailable")?;
    let address = server
        .server_addr()
        .to_ip()
        .ok_or("inspector_unavailable")?;
    let host = address.to_string();
    let origin = format!("http://{host}");
    let token = random_id();
    println!(
        "{}",
        json!({"url":format!("{origin}/#{token}"),"local_only":true})
    );
    for mut request in server.incoming_requests() {
        let headers = request.headers().to_vec();
        let value_of = |name: &'static str| {
            headers
                .iter()
                .find(|h| h.field.equiv(name))
                .map(|h| h.value.as_str().to_string())
        };
        let allowed = value_of("Host").as_deref() == Some(&host)
            && value_of("Origin").is_none_or(|v| v == origin);
        let path = request.url().to_string();
        let authorized = value_of("Authorization").as_deref() == Some(&format!("Bearer {token}"));
        if allowed && authorized && request.method() == &Method::Get && path == "/api/live" {
            if streams.fetch_add(1, Ordering::AcqRel) >= 4 {
                streams.fetch_sub(1, Ordering::AcqRel);
                let _ =
                    request.respond(Response::from_string("stream_limit").with_status_code(429));
                continue;
            }
            let session = session.clone();
            let streams = streams.clone();
            let after = value_of("X-Savior-Cursor")
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            std::thread::spawn(move || {
                let _ = stream_session(request, session, after);
                streams.fetch_sub(1, Ordering::AcqRel);
            });
            continue;
        }
        if allowed && authorized && request.method() == &Method::Get && path == "/api/export" {
            let result = (|| -> ReviewResult<Vec<u8>> {
                let store = TraceStore::open(&directory)?;
                snapshot(&store)?;
                fs::read(store.directory.join("traces.parquet")).map_err(|_| "export_failed".into())
            })();
            let (status, bytes) = match result {
                Ok(bytes) => (200, bytes),
                Err(code) => (400, json!({"error":code}).to_string().into_bytes()),
            };
            let response = Response::from_data(bytes)
                .with_status_code(status)
                .with_header(header("Content-Type", "application/octet-stream"))
                .with_header(header(
                    "Content-Disposition",
                    "attachment; filename=\"savior-replacements.parquet\"",
                ))
                .with_header(header("Cache-Control", "no-store"))
                .with_header(header("X-Content-Type-Options", "nosniff"));
            let _ = request.respond(response);
            continue;
        }
        let mut status = 200;
        let (mime, body) = if !allowed {
            status = 403;
            ("text/plain", "forbidden".into())
        } else if request.method() == &Method::Get && path == "/" {
            (
                "text/html",
                include_str!("../../../inspector/index.html").into(),
            )
        } else if request.method() == &Method::Get && path == "/app.js" {
            (
                "text/javascript",
                include_str!("../../../inspector/app.js").into(),
            )
        } else if request.method() == &Method::Get && path == "/style.css" {
            (
                "text/css",
                include_str!("../../../inspector/style.css").into(),
            )
        } else if request.method() == &Method::Get && path == "/theme.css" {
            (
                "text/css",
                include_str!("../../../inspector/theme.css").into(),
            )
        } else if request.method() == &Method::Get && path == "/savior.svg" {
            (
                "image/svg+xml",
                include_str!("../../../docs/assets/savior.svg").into(),
            )
        } else if !authorized {
            status = 403;
            (
                "application/json",
                json!({"error":"unauthorized"}).to_string(),
            )
        } else {
            let response = (|| -> ReviewResult<Value> {
                if request.method() == &Method::Get && path == "/api/status" {
                    return TraceStore::recording_settings(&directory, None);
                }
                if request.method() != &Method::Post
                    || value_of("Origin").as_deref() != Some(&origin)
                    || value_of("Content-Type").as_deref() != Some("application/json")
                {
                    return Err("invalid_request".into());
                }
                if request.body_length().is_none_or(|n| n > 16384) {
                    return Err("invalid_request".into());
                } // 16 KiB
                let mut bytes = Vec::new();
                request
                    .as_reader()
                    .take(16385)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "invalid_request")?;
                if bytes.len() > 16384 {
                    return Err("invalid_request".into());
                }
                let input: Value = serde_json::from_slice(&bytes).map_err(|_| "invalid_request")?;
                if path == "/api/consent" {
                    let enabled = input["enabled"].as_bool().ok_or("invalid_request")?;
                    return TraceStore::recording_settings(&directory, Some(enabled));
                }
                let store = TraceStore::open(&directory)?;
                store.prune(now_ms())?;
                match path.as_str() {
                    "/api/events" => Ok(json!(parquet_page(
                        &store,
                        input["before"].as_i64().unwrap_or(i64::MAX),
                        input["after_id"].as_str().unwrap_or(""),
                        input["outcome"].as_str().unwrap_or("")
                    )?)),
                    "/api/annotate" => {
                        store.annotate(
                            input["id"].as_str().ok_or("invalid_request")?,
                            input["annotation"].clone(),
                        )?;
                        Ok(json!({"saved":true}))
                    }
                    "/api/delete" if input["confirm"] == true => {
                        store.delete()?;
                        store.status()
                    }
                    _ => Err("invalid_request".into()),
                }
            })();
            match response {
                Ok(value) => ("application/json", value.to_string()),
                Err(code) => {
                    status = 400;
                    ("application/json", json!({"error":code}).to_string())
                }
            }
        };
        let response=Response::from_string(body).with_status_code(status)
            .with_header(header("Content-Type",mime)).with_header(header("Cache-Control","no-store"))
            .with_header(header("Referrer-Policy","no-referrer")).with_header(header("X-Content-Type-Options","nosniff"))
            .with_header(header("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"));
        let _ = request.respond(response);
    }
    Ok(())
}

fn stream_session(
    request: tiny_http::Request,
    session: Arc<Mutex<crate::observation::session::Session>>,
    mut after: u64,
) -> std::io::Result<()> {
    // Explicit flushing avoids tiny_http's chunk buffer delaying small events.
    let mut writer = request.into_writer();
    writer.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n\r\n")?;
    let mut first = true;
    loop {
        let snapshot = {
            let session = session.lock().unwrap();
            if first || session.sequence > after {
                Some(session.snapshot(after))
            } else {
                None
            }
        };
        if let Some(snapshot) = snapshot {
            after = snapshot["sequence"].as_u64().unwrap_or(0);
            write!(writer, "data: {snapshot}\n\n")?;
        } else {
            writer.write_all(b": keepalive\n\n")?;
        }
        writer.flush()?;
        first = false;
        std::thread::sleep(Duration::from_millis(250));
    }
}
