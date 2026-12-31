use std::fs;
use std::path::{Path, PathBuf};

use otolith::{Error, decode_bytes, decode_file, decode_file_with_limit};

const FORMATS: [&str; 8] = ["wav", "mp3", "m4a", "flac", "ogg", "opus", "webm", "mp4"];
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

fn correlation(a: &[f32], b: &[f32]) -> f64 {
    let n = a.len().min(b.len());
    let mut dot = 0f64;
    let mut aa = 0f64;
    let mut bb = 0f64;
    for i in 0..n {
        let x = f64::from(a[i]);
        let y = f64::from(b[i]);
        dot += x * y;
        aa += x * x;
        bb += y * y;
    }
    dot / (aa.sqrt() * bb.sqrt())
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
    for name in ["sample.m4a", "sample.mp4", "sample.webm", "sample.mp3"] {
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
#[cfg(not(windows))]
fn decodes_relative_colon_path_with_ffmpeg() {
    let name = format!("otolith-test-{}:colon.wma", std::process::id());
    let path = PathBuf::from(&name);
    fs::copy(audio_dir().join("sample.wma"), &path).unwrap();
    let result = decode_file(&path);
    let _ = fs::remove_file(&path);
    let installed = ffmpeg_installed();
    match result {
        Ok(samples) if installed => check_clip(&name, &samples),
        Ok(_) => panic!("decoded without ffmpeg"),
        Err(Error::Audio(message)) if !installed => {
            assert!(message.contains("ffmpeg not found"), "{message}");
        }
        Err(error) => panic!("colon path failed: {error}"),
    }
}

#[test]
fn opus_trims_encoder_delay_and_padding() {
    let dir = audio_dir();
    let wav = decode_file(dir.join("sample.wav")).unwrap();
    for (name, max_delta) in [("sample.opus", 0), ("sample.webm", 8), ("sample.mp4", 0)] {
        let samples = decode_file(dir.join(name)).unwrap();
        let delta = samples.len().abs_diff(EXPECTED_SAMPLES);
        assert!(delta <= max_delta, "{name}: {} samples", samples.len());
        assert!(correlation(&wav, &samples) > 0.99, "{name}: misaligned");
    }
}

#[test]
fn decodes_fragmented_and_multitrack_mp4_opus() {
    let dir = audio_dir();
    let wav = decode_file(dir.join("sample.wav")).unwrap();
    for name in ["sample-fragmented.mp4", "sample-multitrack.mp4"] {
        let path = dir.join(name);
        let bytes = fs::read(&path).unwrap();
        let from_file = decode_file(&path).unwrap_or_else(|error| panic!("{name}: {error}"));
        let from_bytes =
            decode_bytes(&bytes).unwrap_or_else(|error| panic!("{name} bytes: {error}"));
        for samples in [&from_file, &from_bytes] {
            let delta = samples.len().abs_diff(EXPECTED_SAMPLES);
            assert!(delta <= 300, "{name}: {} samples", samples.len());
            assert!(correlation(&wav, samples) > 0.99, "{name}: misaligned");
        }
    }
}

#[test]
fn decodes_webm_opus_with_short_packets() {
    let dir = audio_dir();
    let wav = decode_file(dir.join("sample.wav")).unwrap();
    let path = dir.join("sample-2.5ms.webm");
    let bytes = fs::read(&path).unwrap();
    for samples in [decode_file(&path).unwrap(), decode_bytes(&bytes).unwrap()] {
        let delta = samples.len().abs_diff(EXPECTED_SAMPLES);
        assert!(delta <= 8, "{} samples", samples.len());
        assert!(correlation(&wav, &samples) > 0.99, "misaligned");
    }
}

#[test]
fn decodes_webm_vorbis() {
    let dir = audio_dir();
    let wav = decode_file(dir.join("sample.wav")).unwrap();
    let samples = decode_file(dir.join("sample-vorbis.webm")).unwrap();
    let delta = samples.len().abs_diff(EXPECTED_SAMPLES);
    assert!(delta <= 8, "{} samples", samples.len());
    assert!(correlation(&wav, &samples) > 0.99, "misaligned");
}

#[test]
fn decodes_webm_without_declared_duration() {
    let dir = audio_dir();
    let wav = decode_file(dir.join("sample.wav")).unwrap();
    let samples = decode_file(dir.join("sample-no-duration.webm")).unwrap();
    assert!(samples.len() > 23_000, "{} samples", samples.len());
    assert!(correlation(&wav, &samples) > 0.99, "misaligned");
}

#[test]
fn rejects_audio_over_sample_limit() {
    let path = audio_dir().join("sample.wav");
    let error = decode_file_with_limit(&path, 20_000).unwrap_err();
    assert!(matches!(error, Error::Limit(_)), "{error}");
    assert!(error.to_string().contains("seconds"), "{error}");
    assert_eq!(
        decode_file_with_limit(&path, EXPECTED_SAMPLES)
            .unwrap()
            .len(),
        EXPECTED_SAMPLES
    );

    let error = decode_file_with_limit(audio_dir().join("sample.mp3"), 20_000).unwrap_err();
    assert!(matches!(error, Error::Limit(_)), "{error}");

    if ffmpeg_installed() {
        let error = decode_file_with_limit(audio_dir().join("sample.wma"), 20_000).unwrap_err();
        assert!(matches!(error, Error::Limit(_)), "{error}");
    }
}

#[test]
fn truncated_audio_returns_error() {
    let bytes = fs::read(audio_dir().join("sample.mp3")).unwrap();
    let error = decode_bytes(&bytes[..500]).unwrap_err();
    assert!(matches!(error, Error::Audio(_)));
}

#[test]
fn rejects_playlists_and_manifests() {
    let playlist = format!("#EXTM3U\n{}\n", audio_dir().join("sample.wav").display());
    let padded_playlist = format!("{}\n{playlist}", " ".repeat(5000));
    let padded_manifest = format!("{}<MPD></MPD>", " ".repeat(5000));
    let path = std::env::temp_dir().join(format!("otolith-test-{}.m3u8", std::process::id()));

    for content in [&playlist, &padded_playlist, &padded_manifest] {
        let error = decode_bytes(content.as_bytes()).unwrap_err();
        assert!(matches!(error, Error::Audio(_)));
        assert!(error.to_string().contains("playlist"), "{error}");

        fs::write(&path, content).unwrap();
        let result = decode_file(&path);
        let _ = fs::remove_file(&path);
        let error = result.unwrap_err();
        assert!(matches!(error, Error::Audio(_)));
        assert!(error.to_string().contains("playlist"), "{error}");
    }
}

#[test]
fn malformed_or_missing_audio_returns_error() {
    let error = decode_bytes(b"this is not audio").unwrap_err();
    assert!(matches!(error, Error::Audio(_)));
    let error = decode_file(audio_dir().join("missing.wav")).unwrap_err();
    assert!(matches!(error, Error::Audio(_)));
}
