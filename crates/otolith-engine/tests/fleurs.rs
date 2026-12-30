// FLEURS accuracy and #107 real-audio regressions. Ignored by default because models are downloaded, not committed.
// Run: OTOLITH_MODEL_DIR=/path/to/models cargo test -p tinyasr --test fleurs -- --ignored --nocapture

mod common;
use common::*;

use std::fs;

const FLEURS: &[(&str, &str, &str, bool, f64)] = &[
    // (language fixture name, model file, model language code, character-level, max WER)
    ("en", "en-ru-uk.tzf", "en", false, 0.10),
    ("hi", "hi-mr-ur.tzf", "hi", false, 0.28),
    ("ar", "ar.tzf", "ar", false, 0.12),
    ("zh", "zh.tzf", "zh-Hans", true, 0.12),
];

#[test]
#[ignore = "needs downloaded models"]
fn fleurs_wer() {
    let dir = fixtures_dir();
    for &(lang, model, code, chars, max) in FLEURS {
        let m = load_models(model);
        let tsv = fs::read_to_string(dir.join(format!("{lang}.tsv"))).unwrap();
        let (mut errors, mut refs, mut n) = (0usize, 0usize, 0usize);
        for line in tsv.lines().filter(|l| !l.trim().is_empty()) {
            let (file, reference) = line.split_once('\t').unwrap();
            let audio = read_wav(&dir.join(lang).join(file));
            let got = transcribe(&m, code, &audio, 64000);
            let (_, e, r) = wer(reference, &got, chars);
            errors += e;
            refs += r;
            n += 1;
        }
        let rate = errors as f64 / refs.max(1) as f64;
        eprintln!(
            "{lang} ({code}): {n} clips, WER {:.1}% ({errors}/{refs})",
            rate * 100.0
        );
        assert!(
            rate <= max,
            "{lang} WER {:.1}% exceeds threshold {:.1}%",
            rate * 100.0,
            max * 100.0
        );
    }
}

#[test]
#[ignore = "needs downloaded models"]
fn bug107_mid_speech() {
    let m = load_models("en-ru-uk.tzf");
    let dir = fixtures_dir();
    let line = fs::read_to_string(dir.join("bug107_mid_speech.tsv")).unwrap();
    let (file, reference) = line.trim().split_once('\t').unwrap();
    let audio = read_wav(&dir.join(file));
    let got = transcribe(&m, "en", &audio, 64000);
    let (rate, e, r) = wer(reference, &got, false);
    eprintln!("#107 mid-speech: WER {:.1}% ({e}/{r}): {got}", rate * 100.0);
    assert!(
        got.to_lowercase().contains("boulevard") && got.to_lowercase().contains("glass"),
        "opening words lost: {got}"
    );
    assert!(
        rate <= 0.40,
        "#107 mid-speech WER {:.1}% exceeds 40%",
        rate * 100.0
    );
}

#[test]
#[ignore = "needs downloaded models"]
fn bug107_tail_after_pause() {
    let m = load_models("en-ru-uk.tzf");
    let dir = fixtures_dir();
    let line = fs::read_to_string(dir.join("bug107_tail_after_pause.tsv")).unwrap();
    let (file, reference) = line.trim().split_once('\t').unwrap();
    let audio = read_wav(&dir.join(file));
    let got = transcribe(&m, "en", &audio, 64000);
    let (rate, e, r) = wer(reference, &got, false);
    eprintln!(
        "#107 tail after pause: WER {:.1}% ({e}/{r}): {got}",
        rate * 100.0
    );
    let lower = got.to_lowercase();
    assert!(
        lower.contains("satellite") && lower.contains("insects") && lower.contains("mates"),
        "tail after pause lost: {got}"
    );
    assert!(
        rate <= 0.12,
        "#107 tail after pause WER {:.1}% exceeds 12%",
        rate * 100.0
    );
}
