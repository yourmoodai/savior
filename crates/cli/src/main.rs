mod commands;
mod network;
mod prepare;

fn main() {
    #[cfg(feature = "filter-staging")]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("filter")) {
        let args: Vec<_> = std::env::args_os().skip(2).collect();
        if !matches!(
            args.first().and_then(|s| s.to_str()),
            Some("development" | "staging")
        ) {
            println!(
                "{}",
                serde_json::json!({"version":1,"status":"error","code":"invalid_command"})
            );
            std::process::exit(2);
        }
        let status = std::env::current_exe().and_then(|exe| {
            std::process::Command::new(exe.with_file_name(format!(
                "savior-filter-host{}",
                std::env::consts::EXE_SUFFIX
            )))
            .args(args)
            .status()
        });
        match status.ok().and_then(|s| s.code()) {
            Some(code) => std::process::exit(code),
            None => {
                println!(
                    "{}",
                    serde_json::json!({"version":1,"status":"error","code":"filter_host_unavailable"})
                );
                std::process::exit(1);
            }
        }
    }
    if std::env::args().nth(1).as_deref() == Some("network") {
        let code = network::launch().unwrap_or_else(|_| {
            println!("{}", serde_json::json!({"version":1,"status":"error","code":"network_runtime_unavailable"}));
            1
        });
        std::process::exit(code);
    }
    commands::dispatch(true);
}
