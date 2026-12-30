// Shared helpers are compiled into each integration test binary, so each binary uses only some of them.
#![allow(dead_code)]

// Shared helpers for the model-backed regression tests.

use std::fs;
use std::path::{Path, PathBuf};

use tinyasr::{Models, Transcription};

pub fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fleurs")
}

pub fn model_dir() -> PathBuf {
    if let Ok(d) = std::env::var("OTOLITH_MODEL_DIR") {
        return PathBuf::from(d);
    }
    let home = std::env::var("HOME").unwrap_or_default();
    PathBuf::from(home).join(".cache/otolith/models")
}

pub fn load_models(model_file: &str) -> Models {
    let dir = model_dir();
    let asr = dir.join(model_file);
    let vad = dir.join("silero_vad.onnx");
    Models::load_file(&asr, &vad).unwrap_or_else(|e| {
        panic!(
            "cannot load {} and {}: {e} (run scripts/fetch-models.py)",
            asr.display(),
            vad.display()
        )
    })
}

/// Read a mono 16 kHz PCM16 WAV file produced for fixtures into mono f32 samples.
pub fn read_wav(path: &Path) -> Vec<f32> {
    let b = fs::read(path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    assert_eq!(&b[0..4], b"RIFF");
    assert_eq!(&b[8..12], b"WAVE");
    let mut pos = 12;
    let mut data: Option<(usize, usize)> = None;
    let mut format_ok = false;
    while pos + 8 <= b.len() {
        let id = &b[pos..pos + 4];
        let len = u32::from_le_bytes(b[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = &b[pos + 8..(pos + 8 + len).min(b.len())];
        if id == b"fmt " && body.len() >= 16 {
            let format = u16::from_le_bytes(body[0..2].try_into().unwrap());
            let channels = u16::from_le_bytes(body[2..4].try_into().unwrap());
            let rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
            let bits = u16::from_le_bytes(body[14..16].try_into().unwrap());
            format_ok = (format, channels, rate, bits) == (1, 1, 16000, 16);
        } else if id == b"data" {
            data = Some((pos + 8, len));
            break;
        }
        pos += 8 + len + (len & 1);
    }
    assert!(
        format_ok,
        "{}: expected mono 16 kHz PCM16 WAV",
        path.display()
    );
    let (start, len) = data.unwrap_or_else(|| panic!("{}: no data chunk", path.display()));
    let data = &b[start..(start + len).min(b.len())];
    data.chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0)
        .collect()
}

pub fn transcribe(m: &Models, lang: &str, audio: &[f32], chunk: usize) -> String {
    let mut t = Transcription::new(m, lang, 4).unwrap();
    let mut words = Vec::new();
    for c in audio.chunks(chunk.max(1)) {
        t.push(c);
        for w in t.by_ref() {
            words.extend(w.into_iter().map(|w| w.text));
        }
    }
    t.finish();
    for w in t {
        words.extend(w.into_iter().map(|w| w.text));
    }
    words.join(" ")
}

fn noise(c: char) -> bool {
    c.is_ascii_punctuation()
        || matches!(
            c,
            '।' | '၊'
                | '။'
                | '،'
                | '؛'
                | '؟'
                | '۔'
                | '。'
                | '、'
                | '“'
                | '”'
                | '‘'
                | '’'
                | '«'
                | '»'
                | '…'
                | '—'
                | '–'
        )
}

pub fn normalize(text: &str, chars: bool) -> Vec<String> {
    let text = text.to_lowercase();
    if chars {
        text.chars()
            .filter(|c| !c.is_whitespace() && !noise(*c))
            .map(|c| c.to_string())
            .collect()
    } else {
        text.split(|c: char| c.is_whitespace() || noise(c))
            .filter(|w| !w.is_empty())
            .map(str::to_string)
            .collect()
    }
}

pub fn levenshtein(a: &[String], b: &[String]) -> usize {
    let mut d: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.iter().enumerate() {
        let mut prev = d[0];
        d[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let cur = d[j + 1];
            d[j + 1] = if x == y {
                prev
            } else {
                1 + d[j].min(d[j + 1]).min(prev)
            };
            prev = cur;
        }
    }
    d[b.len()]
}

pub fn wer(reference: &str, hypothesis: &str, chars: bool) -> (f64, usize, usize) {
    let r = normalize(reference, chars);
    let h = normalize(hypothesis, chars);
    let e = levenshtein(&r, &h);
    (e as f64 / r.len().max(1) as f64, e, r.len())
}
