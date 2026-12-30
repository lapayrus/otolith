// One-hour streamed file test. Ignored by default; run in its own CI job with downloaded models:
// OTOLITH_MODEL_DIR=/path/to/models MALLOC_ARENA_MAX=1 cargo test -p tinyasr --test long_audio -- --ignored --nocapture

mod common;
use common::*;

use std::fs;
use tinyasr::Transcription;

fn peak_mib() -> Option<f64> {
    let s = fs::read_to_string("/proc/self/status").ok()?;
    let kb: f64 = s
        .lines()
        .find(|l| l.starts_with("VmHWM:"))?
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()?;
    Some(kb / 1024.0)
}

#[test]
#[ignore = "one-hour audio; run as a separate job"]
fn one_hour_file_memory_bounded() {
    let m = load_models("en-ru-uk.tzf");
    let dir = fixtures_dir();
    let audio = read_wav(&dir.join("en").join("15158676295442294624.wav"));
    let mut t = Transcription::new(&m, "en", 4).unwrap();
    let before = peak_mib().unwrap_or(0.0);
    let total = 3600 * 16000usize;
    let mut sent = 0usize;
    let mut words = 0usize;
    while sent < total {
        let take = audio.len().min(total - sent);
        t.push(&audio[..take]);
        sent += take;
        for w in t.by_ref() {
            words += w.len();
        }
        if sent % (60 * 16000) < audio.len() {
            eprintln!(
                "{:.0} min: {words} words, peak {:.0} MiB",
                sent as f64 / 960000.0,
                peak_mib().unwrap_or(0.0)
            );
        }
    }
    t.finish();
    for w in t {
        words += w.len();
    }
    let peak = peak_mib().unwrap_or(0.0);
    eprintln!(
        "1 hour done: {words} words, peak {:.0} MiB (before {:.0} MiB)",
        peak, before
    );
    assert!(words > 1000, "too few words decoded for one hour: {words}");
    if peak > 0.0 {
        assert!(peak <= 150.0, "one-hour peak RSS {peak:.0} MiB > 150 MiB");
    }
}
