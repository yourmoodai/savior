mod commands;
mod network;
mod prepare;

fn main() {
    if std::env::args().nth(1).as_deref() == Some("network") {
        let code = network::launch().unwrap_or_else(|_| {
            println!("{}", serde_json::json!({"version":1,"status":"error","code":"network_runtime_unavailable"}));
            1
        });
        std::process::exit(code);
    }
    commands::dispatch(true);
}
