use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

fn binary() -> &'static str {
    env!("CARGO_BIN_EXE_otolith")
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "otolith-cli-{label}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn beam_above_cap_is_usage_error() {
    let output = Command::new(binary())
        .args([
            "transcribe",
            "missing.wav",
            "--language",
            "en",
            "--beam",
            "33",
        ])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("at most"), "stderr: {stderr}");
}

#[test]
fn models_list_prints_pinned_catalog() {
    let output = Command::new(binary())
        .args(["models", "list"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(stdout.starts_with("source\thttps://"));
    assert!(stdout.contains("\nrevision\t"));
    assert!(stdout.contains("\nlanguage\tfile\n"));
    assert!(stdout.lines().any(|line| line == "en\ten-ru-uk.tzf"));
    assert!(
        stdout
            .lines()
            .any(|line| line.starts_with("en-ru-uk.tzf.gz\ten-ru-uk.tzf\t"))
    );
}

#[test]
fn missing_target_and_audio_have_clear_exit_codes() {
    let usage = Command::new(binary())
        .args(["transcribe", "missing.wav"])
        .output()
        .unwrap();
    assert_eq!(usage.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&usage.stderr);
    assert!(stderr.contains("--language") && stderr.contains("--model"));

    let audio = Command::new(binary())
        .args(["transcribe", "missing.wav", "--language", "en"])
        .output()
        .unwrap();
    assert_eq!(audio.status.code(), Some(3));
    assert!(String::from_utf8_lossy(&audio.stderr).contains("audio error"));

    let language = Command::new(binary())
        .args(["transcribe", "missing.wav", "--language", "xx"])
        .output()
        .unwrap();
    assert_eq!(language.status.code(), Some(5));
    assert!(String::from_utf8_lossy(&language.stderr).contains("language error"));

    let mismatch = Command::new(binary())
        .args([
            "transcribe",
            "missing.wav",
            "--language",
            "en",
            "--model",
            "zh.tzf",
        ])
        .output()
        .unwrap();
    assert_eq!(mismatch.status.code(), Some(5));
    assert!(String::from_utf8_lossy(&mismatch.stderr).contains("not covered by model"));

    let covered = Command::new(binary())
        .args([
            "transcribe",
            "missing.wav",
            "--language",
            "en",
            "--model",
            "en-fa.tzf",
        ])
        .output()
        .unwrap();
    assert_eq!(covered.status.code(), Some(3));
    assert!(String::from_utf8_lossy(&covered.stderr).contains("audio error"));

    let alias = Command::new(binary())
        .args(["transcribe", "missing.wav", "--language", "ckb"])
        .output()
        .unwrap();
    assert_eq!(alias.status.code(), Some(5));
    assert!(String::from_utf8_lossy(&alias.stderr).contains("not supported by the selected model"));
}

#[test]
fn invalid_stdin_audio_is_audio_error() {
    let mut child = Command::new(binary())
        .args(["transcribe", "-", "--language", "en"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"not audio").unwrap();
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    assert_eq!(output.status.code(), Some(3));
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("audio error"),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn unknown_language_and_bad_source_have_clear_exit_codes() {
    let dir = TempDir::new("models");

    let unknown = Command::new(binary())
        .args(["models", "fetch", "xx", "--model-dir"])
        .arg(dir.path())
        .output()
        .unwrap();
    assert_eq!(unknown.status.code(), Some(5));
    assert!(String::from_utf8_lossy(&unknown.stderr).contains("language error"));

    let mirror = Command::new(binary())
        .args([
            "models",
            "fetch",
            "en",
            "--mirror",
            "ftp://example.com",
            "--model-dir",
        ])
        .arg(dir.path())
        .output()
        .unwrap();
    assert_eq!(mirror.status.code(), Some(4));
    assert!(String::from_utf8_lossy(&mirror.stderr).contains("invalid model mirror URL"));

    let source = Command::new(binary())
        .args(["models", "fetch", "en", "--source-dir"])
        .arg(dir.path())
        .arg("--model-dir")
        .arg(dir.path().join("cache"))
        .output()
        .unwrap();
    assert_eq!(source.status.code(), Some(4));
    assert!(String::from_utf8_lossy(&source.stderr).contains("model source"));
}

#[test]
fn models_fetch_requires_a_language() {
    let output = Command::new(binary())
        .args(["models", "fetch"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
}

#[test]
#[ignore = "needs downloaded models"]
fn transcribes_cli_formats_with_models() {
    let model_dir = if let Ok(dir) = std::env::var("OTOLITH_MODEL_DIR") {
        PathBuf::from(dir)
    } else {
        PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".cache/otolith/models")
    };
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fleurs");
    let tsv = fs::read_to_string(fixtures.join("en.tsv")).unwrap();
    let clip_name = tsv.lines().next().unwrap().split('\t').next().unwrap();
    let clip = fixtures.join("en").join(clip_name);
    let clip_bytes = fs::read(&clip).unwrap();

    let text = Command::new(binary())
        .arg("transcribe")
        .arg(&clip)
        .args(["--language", "en", "--format", "text", "--model-dir"])
        .arg(&model_dir)
        .output()
        .unwrap();
    assert!(
        text.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&text.stderr)
    );
    assert!(
        String::from_utf8_lossy(&text.stdout)
            .to_lowercase()
            .contains("beer")
    );

    let mut child = Command::new(binary())
        .args(["transcribe", "-", "--language", "en", "--format", "srt"])
        .arg("--model-dir")
        .arg(&model_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(&clip_bytes).unwrap();
    drop(stdin);
    let srt = child.wait_with_output().unwrap();
    assert!(
        srt.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&srt.stderr)
    );
    let srt_text = String::from_utf8(srt.stdout).unwrap();
    assert!(srt_text.starts_with("1\n00:00:"));
    assert!(srt_text.contains(" --> "));

    let vtt = Command::new(binary())
        .arg("transcribe")
        .arg(&clip)
        .args(["--language", "en", "--format", "vtt", "--model-dir"])
        .arg(&model_dir)
        .output()
        .unwrap();
    assert!(
        vtt.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&vtt.stderr)
    );
    let vtt_text = String::from_utf8(vtt.stdout).unwrap();
    assert!(vtt_text.starts_with("WEBVTT\n\n"));
    assert!(vtt_text.contains(" --> "));

    let words = Command::new(binary())
        .arg("transcribe")
        .arg(&clip)
        .args([
            "--model",
            "en-ru-uk.tzf",
            "--format",
            "words",
            "--model-dir",
        ])
        .arg(&model_dir)
        .output()
        .unwrap();
    assert!(
        words.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&words.stderr)
    );
    let value: serde_json::Value = serde_json::from_slice(&words.stdout).unwrap();
    assert_eq!(value["language"], "en");
    let words = value["words"].as_array().unwrap();
    assert!(!words.is_empty());
    assert!(words[0]["text"].is_string());
    assert!(words[0]["start"].is_number());
    assert!(words[0]["end"].is_number());
    assert!(words[0]["join"].is_boolean());
    let joined = words
        .iter()
        .filter_map(|word| word["text"].as_str())
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    assert!(joined.contains("beer"));
}
