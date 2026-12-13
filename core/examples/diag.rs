// cargo run --example diag -- <Game.log>
fn main() {
    let path = std::env::args().nth(1).expect("path");
    let dir = tempfile::tempdir().unwrap();
    let engine = pi_core::Engine::new(dir.path(), |_| {}).unwrap();
    let mut s = engine.settings();
    s.game_log_path = path;
    s.uex_token = "secret-token".into();
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async { engine.save_settings(s).unwrap(); });
    let out = engine.export_diagnostics("0.1.15").unwrap();
    println!("{}", out.display());
    let mut z = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
    for i in 0..z.len() { let f = z.by_index(i).unwrap(); println!("  {} ({} bytes)", f.name(), f.size()); }
    let mut st = String::new();
    use std::io::Read;
    z.by_name("settings.json").unwrap().read_to_string(&mut st).unwrap();
    println!("token removed: {}", !st.contains("secret-token"));
    std::fs::remove_file(out).ok();
}
