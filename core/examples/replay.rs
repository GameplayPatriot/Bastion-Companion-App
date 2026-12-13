// Time a full Game.log replay: cargo run --release --example replay -- <Game.log>
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
#[tokio::main]
async fn main() {
    let path = std::env::args().nth(1).expect("path");
    let dir = tempfile::tempdir().unwrap();
    let n = Arc::new(AtomicUsize::new(0));
    let n2 = n.clone();
    let engine = pi_core::Engine::new(dir.path(), move |_| { n2.fetch_add(1, Ordering::Relaxed); }).unwrap();
    engine.names().set_offline(true);
    let mut s = engine.settings();
    s.game_log_path = path.clone();
    s.telemetry_enabled = false;
    let t = std::time::Instant::now();
    engine.save_settings(s).unwrap();
    let size = std::fs::metadata(&path).unwrap().len();
    // wait until events stop growing
    let mut last = 0; let mut stable = 0;
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let c = n.load(Ordering::Relaxed);
        if t.elapsed().as_millis() % 10000 < 500 { println!("  t={:.0}s events={}", t.elapsed().as_secs_f64(), c); }
        if c == last { stable += 1; if stable >= 30 { break; } } else { stable = 0; last = c; }
        if t.elapsed().as_secs() > 200 { println!("TIMEOUT"); break; }
    }
    println!("{} MB replayed, {} UI events, {:.1}s (incl. 15s idle wait)", size / 1_000_000, last, t.elapsed().as_secs_f64());
}
