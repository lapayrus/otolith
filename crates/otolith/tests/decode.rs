use std::fs;
use std::path::{Path, PathBuf};

use otolith::{Error, decode_bytes, decode_file};

const FORMATS: [&str; 7] = ["wav", "mp3", "m4a", "flac", "ogg", "opus", "webm"];
const EXPECTED_SAMPLES: usize = 24_000; // 1.5 s at 16 kHz

fn audio_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/audio")
}

fn ffmpeg_installed() -> bool {
    std::process::Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok()
}

fn check_clip(name: &str, samples: &[f32]) {
    let delta = samples.len().abs_diff(EXPECTED_SAMPLES);
    assert!(delta <= 700, "{name}: {} samples", samples.len());
    assert!(
        samples
            .iter()
            .all(|s| s.is_finite() && (-1.0..=1.0).contains(s))
    );
    let rms = (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt();
    assert!(rms > 0.02, "{name}: rms {rms}");
}

#[test]
fn decodes_supported_files_to_16k_mono() {
    for format in FORMATS {
        let name = format!("sample.{format}");
        let samples =
            decode_file(audio_dir().join(&name)).unwrap_or_else(|error| panic!("{name}: {error}"));
        check_clip(&name, &samples);
    }
}

#[test]
fn decodes_supported_bytes() {
    for name in ["sample.m4a", "sample.webm", "sample.mp3"] {
        let bytes = fs::read(audio_dir().join(name)).unwrap();
        let samples = decode_bytes(&bytes).unwrap_or_else(|error| panic!("{name}: {error}"));
        check_clip(name, &samples);
    }
}

#[test]
fn uses_ffmpeg_fallback_for_other_formats() {
    let path = audio_dir().join("sample.wma");
    let installed = ffmpeg_installed();
    match decode_file(&path) {
        Ok(samples) if installed => check_clip("sample.wma", &samples),
        Ok(_) => panic!("wma decoded without ffmpeg"),
        Err(Error::Audio(message)) if !installed => {
            assert!(message.contains("ffmpeg not found"), "{message}");
        }
        Err(error) => panic!("wma decode failed: {error}"),
    }
    let bytes = fs::read(&path).unwrap();
    match decode_bytes(&bytes) {
        Ok(samples) if installed => check_clip("sample.wma bytes", &samples),
        Ok(_) => panic!("wma bytes decoded without ffmpeg"),
        Err(Error::Audio(message)) if !installed => {
            assert!(message.contains("ffmpeg not found"), "{message}");
        }
        Err(error) => panic!("wma bytes decode failed: {error}"),
    }
}

#[test]
fn malformed_or_missing_audio_returns_error() {
    let error = decode_bytes(b"this is not audio").unwrap_err();
    assert!(matches!(error, Error::Audio(_)));
    let error = decode_file(audio_dir().join("missing.wav")).unwrap_err();
    assert!(matches!(error, Error::Audio(_)));
}
