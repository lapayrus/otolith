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

fn read_wav(path: &Path) -> Vec<f32> {
    let bytes = fs::read(path).unwrap();
    let mut pos = 12;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let len = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        if id == b"data" {
            let data = &bytes[pos + 8..(pos + 8 + len).min(bytes.len())];
            return data
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| i16::from_le_bytes(*c) as f32 / 32768.0)
                .collect();
        }
        pos += 8 + len + (len & 1);
    }
    panic!("{}: no data chunk", path.display());
}

fn english_clip() -> Vec<f32> {
    let dir = fixtures_dir();
    let line = fs::read_to_string(dir.join("en.tsv")).unwrap();
    let (file, _) = line.lines().next().unwrap().split_once('\t').unwrap();
    read_wav(&dir.join("en").join(file))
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
