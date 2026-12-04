use std::{
    env, fs,
    net::{SocketAddr, TcpListener},
    path::PathBuf,
    process::Command,
    thread,
    time::{Duration, Instant},
};

#[test]
fn listening_fixture() {
    let Some(ready) = env::var_os("SAVIOR_TEST_GATEWAY_READY") else {
        return;
    };
    let ready = PathBuf::from(ready);
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let partial = ready.with_extension("partial");
    fs::write(&partial, listener.local_addr().unwrap().to_string()).unwrap();
    fs::rename(partial, &ready).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while ready.exists() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn stopping_the_cli_releases_the_gateway_listener() {
    let directory = tempfile::tempdir().unwrap();
    let exe = env::consts::EXE_SUFFIX;
    let cli = directory.path().join(format!("savior{exe}"));
    fs::copy(env!("CARGO_BIN_EXE_savior"), &cli).unwrap();
    fs::copy(
        env::current_exe().unwrap(),
        directory.path().join(format!("savior-network{exe}")),
    )
    .unwrap();
    let mut command = Command::new(cli);
    command.arg("network");
    assert_listener_lifetime(directory.path(), command);
}

#[cfg(unix)]
#[test]
fn stopping_the_node_entry_releases_the_gateway_listener() {
    let directory = tempfile::tempdir().unwrap();
    let checkout = directory.path();
    let bridge = checkout.join("bridge");
    fs::create_dir(&bridge).unwrap();
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../bridge");
    for entry in fs::read_dir(source).unwrap() {
        let entry = entry.unwrap();
        if entry.path().is_file() {
            fs::copy(entry.path(), bridge.join(entry.file_name())).unwrap();
        }
    }
    let binaries = checkout.join("target/release");
    fs::create_dir_all(&binaries).unwrap();
    fs::copy(env::current_exe().unwrap(), binaries.join("savior-network")).unwrap();
    let mut command = Command::new("node");
    command
        .arg(bridge.join("cli.mjs"))
        .arg("network")
        .env_remove("SAVIOR_RUNTIME_DIR")
        .env_remove("SAVIOR_RELEASE_MANIFEST_SHA256");
    assert_listener_lifetime(checkout, command);
}

#[test]
fn installed_cli_refuses_a_sibling_gateway() {
    let directory = tempfile::tempdir().unwrap();
    let exe = env::consts::EXE_SUFFIX;
    let cli = directory.path().join(format!("savior{exe}"));
    fs::copy(env!("CARGO_BIN_EXE_savior-installed"), &cli).unwrap();
    fs::copy(
        env::current_exe().unwrap(),
        directory.path().join(format!("savior-network{exe}")),
    )
    .unwrap();
    let output = Command::new(cli)
        .args(["network", "--list"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    let response: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(response["code"], "invalid_command");
}

fn assert_listener_lifetime(directory: &std::path::Path, mut command: Command) {
    let ready = directory.join("listening");
    let mut wrapper = command
        .args(["--exact", "listening_fixture"])
        .env("SAVIOR_TEST_GATEWAY_READY", &ready)
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let address: SocketAddr = loop {
        if let Ok(value) = fs::read_to_string(&ready) {
            break value.parse().unwrap();
        }
        assert!(
            wrapper.try_wait().unwrap().is_none(),
            "gateway exited before listening"
        );
        assert!(Instant::now() < deadline, "gateway did not start");
        thread::sleep(Duration::from_millis(20));
    };
    assert!(TcpListener::bind(address).is_err());
    wrapper.kill().unwrap();
    wrapper.wait().unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while TcpListener::bind(address).is_err() {
        assert!(Instant::now() < deadline, "gateway survived the wrapper");
        thread::sleep(Duration::from_millis(20));
    }
}
