// Model-backed API test. Ignored by default because models are downloaded, not committed.
// Run: OTOLITH_MODEL_DIR=/path/to/models cargo test -p otolith -- --ignored --nocapture

use std::fs;
use std::path::{Path, PathBuf};

use otolith::{Engine, EnginePaths, Error, Options};

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fleurs")
}

fn model_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("OTOLITH_MODEL_DIR") {
        return PathBuf::from(dir);
    }
    PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".cache/otolith/models")
}

fn engine() -> Engine {
    let dir = model_dir();
    let paths = EnginePaths {
        asr: dir.join("en-ru-uk.tzf"),
        vad: dir.join("silero_vad.onnx"),
        language: Some(dir.join("tinylid.bin")),
        paragraphs: Some(dir.join("tinypar.tpar")),
    };
    Engine::from_files(paths).unwrap_or_else(|error| {
        panic!(
            "cannot load models from {}: {error} (run scripts/fetch-models.py \
             en-ru-uk.tzf.gz tinylid.bin.gz tinypar.tpar.gz silero_vad.onnx.gz)",
            dir.display()
        )
    })
}

fn english_clip() -> Vec<f32> {
    let dir = fixtures_dir();
    let line = fs::read_to_string(dir.join("en.tsv")).unwrap();
    let (file, _) = line.lines().next().unwrap().split_once('\t').unwrap();
    let path = dir.join("en").join(file);
    otolith::decode_file(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

#[test]
#[ignore = "needs downloaded models"]
fn transcribes_with_vocabulary_and_subtitles() {
    let engine = engine();
    let pcm = english_clip();
    let transcript = engine
        .transcribe(
            &pcm,
            &Options::default()
                .language("en")
                .vocabulary(["Otolith", "Manta"]),
        )
        .unwrap();

    assert_eq!(transcript.language(), Some("en"));
    assert!(transcript.text().to_lowercase().contains("beer"));
    assert!(!transcript.words().is_empty());
    assert!(transcript.words().iter().all(|w| w.end >= w.start));
    assert_eq!(transcript.paragraphs().len(), 1);
    assert!(!transcript.paragraphs()[0].text.is_empty());
    let srt = transcript.to_srt();
    assert!(srt.starts_with("1\n00:00:"));
    assert!(srt.contains(" --> "));
    let vtt = transcript.to_vtt();
    assert!(vtt.starts_with("WEBVTT\n\n"));
    assert!(vtt.contains(" --> "));
}

#[test]
#[ignore = "needs downloaded models"]
fn detects_enabled_language_when_none_given() {
    let engine = engine();
    let pcm = english_clip();
    let detected = engine
        .detect_language(&pcm, &["en", "ru", "uk"])
        .unwrap()
        .expect("a language");
    assert_eq!(detected.language, "en");

    let transcript = engine.transcribe(&pcm, &Options::default()).unwrap();
    assert_eq!(transcript.language(), Some("en"));
    assert!(transcript.text().to_lowercase().contains("beer"));

    let missing = engine
        .transcribe(&pcm, &Options::default().language("xx"))
        .unwrap_err();
    assert!(matches!(missing, Error::Language(_)));
}
