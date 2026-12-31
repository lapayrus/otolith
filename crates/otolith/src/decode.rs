use std::fs::File;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};

use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Fft, FixedSync, Resampler};
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::codecs::audio::well_known::CODEC_ID_OPUS;
use symphonia::core::codecs::registry::CodecRegistry;
use symphonia::core::common::Tier;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::{Duration, TimeBase};
use symphonia_opus::OpusDecoder;

use crate::SAMPLE_RATE;
use crate::error::Error;

static CODECS: LazyLock<CodecRegistry> = LazyLock::new(|| {
    let mut registry = CodecRegistry::new();
    symphonia::default::register_enabled_codecs(&mut registry);
    registry.register_audio_decoder_at_tier::<OpusDecoder>(Tier::Fallback);
    registry
});

/// Decode an audio file to mono 16 kHz `f32` samples in `[-1, 1]`.
///
/// Decodes MP3, AAC-LC (MP4/M4A), FLAC, WAV, OGG/Vorbis and WebM/Opus with
/// Symphonia. Other formats are passed to `ffmpeg` when it is installed and in
/// `PATH`.
pub fn decode_file(path: impl AsRef<Path>) -> Result<Vec<f32>, Error> {
    let path = path.as_ref();
    let display = path.display().to_string();
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    let file = File::open(path).map_err(|error| Error::Audio(format!("{display}: {error}")))?;
    match decode_native(Box::new(file), extension.as_deref()) {
        Ok(samples) => Ok(samples),
        Err(native) => {
            let fallback = decode_with_ffmpeg_file(path);
            fallback_or_error(&display, native, fallback)
        }
    }
}

/// Decode audio bytes to mono 16 kHz `f32` samples in `[-1, 1]`.
///
/// Uses the same formats and `ffmpeg` fallback as [`decode_file`].
pub fn decode_bytes(bytes: &[u8]) -> Result<Vec<f32>, Error> {
    match decode_native(Box::new(Cursor::new(bytes)), None) {
        Ok(samples) => Ok(samples),
        Err(native) => {
            let fallback = decode_with_ffmpeg_bytes(bytes);
            fallback_or_error("audio", native, fallback)
        }
    }
}

fn fallback_or_error(
    source: &str,
    native: String,
    fallback: Result<Option<Vec<f32>>, String>,
) -> Result<Vec<f32>, Error> {
    match fallback {
        Ok(Some(samples)) => Ok(samples),
        Ok(None) => Err(Error::Audio(format!(
            "{source}: {native}; ffmpeg not found"
        ))),
        Err(error) => Err(Error::Audio(format!("{source}: {native}; {error}"))),
    }
}

fn decode_native(
    source: Box<dyn MediaSource + '_>,
    extension: Option<&str>,
) -> Result<Vec<f32>, String> {
    let mss = MediaSourceStream::new(source, Default::default());
    let mut hint = Hint::new();
    if let Some(extension) = extension {
        hint.with_extension(extension);
    }
    let mut format = symphonia::default::get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|error| format!("probe: {error}"))?;

    let (track_id, params, delay, time_base) = {
        let track = format
            .default_track(TrackType::Audio)
            .ok_or_else(|| "no audio track".to_string())?;
        let params = track
            .codec_params
            .as_ref()
            .and_then(|params| params.audio())
            .ok_or_else(|| "audio track has no codec parameters".to_string())?
            .clone();
        (track.id, params, track.delay, track.time_base)
    };
    let mut decoder = CODECS
        .make_audio_decoder(&params, &AudioDecoderOptions::default())
        .map_err(|error| format!("codec: {error}"))?;

    let mut mono = Vec::new();
    let mut interleaved = Vec::new();
    let mut rate = 0u32;
    let mut channels = 0usize;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(SymphoniaError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => {
                return Err("chained streams are not supported".to_string());
            }
            Err(error) => return Err(format!("read packet: {error}")),
        };
        if packet.track_id != track_id {
            continue;
        }
        let buffer = match decoder.decode(&packet) {
            Ok(buffer) => buffer,
            Err(SymphoniaError::DecodeError(_)) | Err(SymphoniaError::IoError(_)) => continue,
            Err(error) => return Err(format!("decode packet: {error}")),
        };
        let buffer_rate = buffer.spec().rate();
        let buffer_channels = buffer.spec().channels().count();
        if rate == 0 {
            rate = buffer_rate;
            channels = buffer_channels;
            if rate == 0 || channels == 0 {
                return Err("audio has no sample rate or channels".to_string());
            }
        } else if rate != buffer_rate || channels != buffer_channels {
            return Err("audio format changes mid-stream".to_string());
        }
        let mut keep = buffer.frames();
        if !packet.dur.is_zero()
            && let Some(valid_frames) = frames_for_duration(packet.dur, time_base, rate)
        {
            keep = keep.min(valid_frames);
        }
        if keep == 0 {
            continue;
        }
        let slice = buffer.slice(..keep);
        interleaved.resize(slice.samples_interleaved(), 0.0);
        slice.copy_to_slice_interleaved(&mut interleaved);
        for frame in interleaved.chunks_exact(channels) {
            let sum: f32 = frame.iter().sum();
            mono.push(sum / channels as f32);
        }
    }

    if rate == 0 {
        return Err("no decodable audio".to_string());
    }
    let pre_skip = if params.codec == CODEC_ID_OPUS {
        match delay {
            Some(delay) => frames_for_duration(Duration::from(delay), time_base, rate)
                .unwrap_or(delay as usize),
            None => opus_pre_skip(&params)
                .map(|samples| samples as u64 * rate as u64 / 48_000)
                .map_or(0, |samples| samples as usize),
        }
    } else {
        0
    };
    let trim = pre_skip.min(mono.len());
    mono.drain(..trim);

    resample(mono, rate).map(sanitize)
}

fn frames_for_duration(
    duration: Duration,
    time_base: Option<TimeBase>,
    rate: u32,
) -> Option<usize> {
    let time_base = time_base?;
    let ticks = u128::from(duration.get());
    let numer = u128::from(time_base.numer.get());
    let denom = u128::from(time_base.denom.get());
    let frames = ticks.checked_mul(numer)?.checked_mul(u128::from(rate))? / denom;
    usize::try_from(frames).ok()
}

fn opus_pre_skip(params: &symphonia::core::codecs::audio::AudioCodecParameters) -> Option<u16> {
    let extra = params.extra_data.as_ref()?;
    if extra.len() >= 12 && &extra[..8] == b"OpusHead" {
        Some(u16::from_le_bytes([extra[10], extra[11]]))
    } else {
        None
    }
}

fn resample(samples: Vec<f32>, rate: u32) -> Result<Vec<f32>, String> {
    if samples.is_empty() || rate == SAMPLE_RATE {
        return Ok(samples);
    }
    if rate == 0 {
        return Err("invalid sample rate 0".to_string());
    }
    if !(8_000..=192_000).contains(&rate) {
        return Err(format!("unsupported sample rate {rate}"));
    }
    let frames = samples.len();
    let mut resampler = Fft::<f32>::new(
        rate as usize,
        SAMPLE_RATE as usize,
        1024,
        1,
        FixedSync::Both,
    )
    .map_err(|error| format!("resampler: {error}"))?;
    let input = InterleavedSlice::new(&samples, 1, frames)
        .map_err(|error| format!("resampler input: {error}"))?;
    let output = resampler
        .process_all(&input, frames, None)
        .map_err(|error| format!("resample: {error}"))?;
    Ok(output.take_data())
}

fn sanitize(samples: Vec<f32>) -> Vec<f32> {
    samples
        .into_iter()
        .map(|sample| {
            if sample.is_finite() {
                sample.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        })
        .collect()
}

fn decode_with_ffmpeg_file(path: &Path) -> Result<Option<Vec<f32>>, String> {
    let mut command = Command::new("ffmpeg");
    command
        .args(["-v", "error", "-nostdin", "-i"])
        .arg(path)
        .args(["-vn", "-map", "0:a:0", "-ac", "1", "-ar"])
        .arg(SAMPLE_RATE.to_string())
        .args(["-f", "f32le", "-acodec", "pcm_f32le", "-"]);
    let output = match command.output() {
        Ok(output) => output,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("cannot run ffmpeg: {error}")),
    };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg failed: {}", stderr.trim()));
    }
    parse_ffmpeg_output(&output.stdout).map(Some)
}

fn decode_with_ffmpeg_bytes(bytes: &[u8]) -> Result<Option<Vec<f32>>, String> {
    let temp = write_temp_file(bytes).map_err(|error| format!("temp file: {error}"))?;
    decode_with_ffmpeg_file(&temp.path)
}

fn parse_ffmpeg_output(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if !bytes.len().is_multiple_of(4) {
        return Err("ffmpeg returned truncated audio".to_string());
    }
    let samples = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|chunk| f32::from_le_bytes(*chunk))
        .collect();
    Ok(sanitize(samples))
}

struct TempFile {
    path: PathBuf,
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

fn write_temp_file(bytes: &[u8]) -> std::io::Result<TempFile> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir();
    loop {
        let name = format!(
            "otolith-{}-{}.tmp",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let path = dir.join(name);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&path) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(bytes) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(error);
                }
                return Ok(TempFile { path });
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resamples_to_16k_without_losing_level() {
        let rate = 32_000;
        let input: Vec<f32> = (0..rate)
            .map(|i| (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / rate as f32).sin() * 0.5)
            .collect();
        let output = resample(input, rate).unwrap();
        assert_eq!(output.len(), 16_000);
        let rms = (output.iter().map(|s| s * s).sum::<f32>() / output.len() as f32).sqrt();
        assert!((rms - 0.5 / 2f32.sqrt()).abs() < 0.02, "rms {rms}");
    }

    #[test]
    fn leaves_16k_unchanged() {
        let input = vec![0.25, -0.5, 0.75];
        assert_eq!(resample(input.clone(), 16_000).unwrap(), input);
    }

    #[test]
    fn rejects_out_of_range_sample_rate() {
        assert!(resample(vec![0.0], 1).is_err());
        assert!(resample(vec![0.0], 4_000_000_000).is_err());
    }

    #[test]
    fn decodes_live_webm_natively() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/audio/sample-no-duration.webm");
        let file = std::fs::File::open(&path).unwrap();
        let samples = decode_native(Box::new(file), Some("webm")).unwrap();
        assert!(samples.len() > 23_000, "{} samples", samples.len());
    }

    #[test]
    fn writes_private_temp_file_and_removes_it() {
        let temp = write_temp_file(b"audio").unwrap();
        let path = temp.path.clone();
        assert!(path.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        drop(temp);
        assert!(!path.exists());
    }
}
