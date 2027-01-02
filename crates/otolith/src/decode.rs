use std::borrow::Cow;
use std::fmt;
use std::fs::File;
use std::io::{self, Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;

use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Fft, FixedSync, Indexing, Resampler};
use symphonia::core::codecs::audio::well_known::CODEC_ID_OPUS;
use symphonia::core::codecs::audio::{AudioCodecParameters, AudioDecoderOptions};
use symphonia::core::codecs::registry::CodecRegistry;
use symphonia::core::common::Tier;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::well_known::FORMAT_ID_ISOMP4;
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

/// Receives decoded mono 16 kHz samples, in order.
type Sink<'a> = &'a mut dyn FnMut(&[f32]);

/// Audio up to this length stays in memory after [`AudioFile::open`] (38 MiB).
const MAX_BUFFERED_SAMPLES: usize = 10 * 60 * SAMPLE_RATE as usize;

/// An audio file that has been checked to decode completely.
///
/// Short audio is kept in memory. Longer audio is decoded again while it is
/// transcribed, so memory use does not grow with its length.
#[derive(Debug)]
pub struct AudioFile {
    path: PathBuf,
    samples: usize,
    max_samples: Option<usize>,
    buffer: Option<Vec<f32>>,
    with_ffmpeg: bool,
}

impl AudioFile {
    /// Decode the file once to check its format and length. Fails with
    /// [`Error::Limit`] once it exceeds `max_samples` mono 16 kHz samples.
    ///
    /// Formats are those of [`decode_file`].
    pub fn open(path: impl AsRef<Path>, max_samples: Option<usize>) -> Result<Self, Error> {
        Self::open_with_buffer(path.as_ref(), max_samples, MAX_BUFFERED_SAMPLES)
    }

    fn open_with_buffer(
        path: &Path,
        max_samples: Option<usize>,
        max_buffered: usize,
    ) -> Result<Self, Error> {
        let mut collector = Collector::new(max_buffered);
        let native = decode_native_file(path, max_samples, &mut |pcm| collector.push(pcm))?;
        let with_ffmpeg = match native {
            Ok(()) => false,
            Err(native) => {
                collector = Collector::new(max_buffered);
                let fallback =
                    decode_with_ffmpeg_file(path, max_samples, &mut |pcm| collector.push(pcm));
                fallback_or_error(&path.display().to_string(), native, fallback, max_samples)?;
                true
            }
        };
        Ok(Self {
            path: path.to_path_buf(),
            samples: collector.samples,
            max_samples,
            buffer: collector.buffer,
            with_ffmpeg,
        })
    }

    /// Length in mono 16 kHz samples.
    pub fn samples(&self) -> usize {
        self.samples
    }

    /// Pass all samples to `sink` in order, without holding them all in memory.
    pub fn stream(&self, sink: &mut dyn FnMut(&[f32])) -> Result<(), Error> {
        if let Some(buffer) = &self.buffer {
            sink(buffer);
            return Ok(());
        }
        let source = self.path.display().to_string();
        if self.with_ffmpeg {
            let result = decode_with_ffmpeg_file(&self.path, self.max_samples, sink);
            let native = "cannot be decoded natively".to_string();
            return fallback_or_error(&source, native, result, self.max_samples);
        }
        decode_native_file(&self.path, self.max_samples, sink)?
            .map_err(|error| Error::Audio(format!("{source}: {error}")))
    }

    /// All samples at once, for recognizers that need the whole recording.
    pub fn to_pcm(&self) -> Result<Cow<'_, [f32]>, Error> {
        if let Some(buffer) = &self.buffer {
            return Ok(Cow::Borrowed(buffer));
        }
        let mut pcm = Vec::with_capacity(self.samples);
        self.stream(&mut |chunk| pcm.extend_from_slice(chunk))?;
        Ok(Cow::Owned(pcm))
    }
}

/// Counts samples and keeps them while they fit.
struct Collector {
    samples: usize,
    max_buffered: usize,
    buffer: Option<Vec<f32>>,
}

impl Collector {
    fn new(max_buffered: usize) -> Self {
        Self {
            samples: 0,
            max_buffered,
            buffer: Some(Vec::new()),
        }
    }

    fn push(&mut self, pcm: &[f32]) {
        self.samples += pcm.len();
        if self.samples > self.max_buffered {
            self.buffer = None;
        }
        if let Some(buffer) = &mut self.buffer {
            buffer.extend_from_slice(pcm);
        }
    }
}

/// Decode an audio file to mono 16 kHz `f32` samples in `[-1, 1]`.
///
/// Decodes MP3, AAC-LC (MP4/M4A), FLAC, WAV, OGG/Vorbis and WebM/Opus with
/// Symphonia. Other formats are passed to `ffmpeg` when it is installed and in
/// `PATH`.
pub fn decode_file(path: impl AsRef<Path>) -> Result<Vec<f32>, Error> {
    decode_file_with_optional_limit(path.as_ref(), None)
}

/// Decode an audio file like [`decode_file`], failing with [`Error::Limit`] once
/// the decoded audio exceeds `max_samples` mono 16 kHz samples. Decoding stops
/// within about five seconds of the cap.
pub fn decode_file_with_limit(
    path: impl AsRef<Path>,
    max_samples: usize,
) -> Result<Vec<f32>, Error> {
    decode_file_with_optional_limit(path.as_ref(), Some(max_samples))
}

fn decode_file_with_optional_limit(
    path: &Path,
    max_samples: Option<usize>,
) -> Result<Vec<f32>, Error> {
    let audio = AudioFile::open_with_buffer(path, max_samples, usize::MAX)?;
    Ok(audio.buffer.unwrap_or_default())
}

/// The outer error is final; the inner one lets `ffmpeg` try the file.
fn decode_native_file(
    path: &Path,
    max_samples: Option<usize>,
    sink: Sink<'_>,
) -> Result<Result<(), String>, Error> {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    let file =
        File::open(path).map_err(|error| Error::Audio(format!("{}: {error}", path.display())))?;
    match decode_native(Box::new(file), extension.as_deref(), max_samples, sink) {
        Ok(()) => Ok(Ok(())),
        Err(DecodeFailure::Limit) => Err(limit_error(max_samples.unwrap_or(0))),
        Err(DecodeFailure::Failed(native)) => Ok(Err(native)),
    }
}

/// Decode audio bytes to mono 16 kHz `f32` samples in `[-1, 1]`.
///
/// Uses the same formats and `ffmpeg` fallback as [`decode_file`].
pub fn decode_bytes(bytes: &[u8]) -> Result<Vec<f32>, Error> {
    let mut samples = Vec::new();
    let native = decode_native(Box::new(Cursor::new(bytes)), None, None, &mut |pcm| {
        samples.extend_from_slice(pcm);
    });
    match native {
        Ok(()) => Ok(samples),
        Err(DecodeFailure::Limit) => Err(limit_error(0)),
        Err(DecodeFailure::Failed(native)) => {
            samples.clear();
            let fallback =
                decode_with_ffmpeg_bytes(bytes, &mut |pcm| samples.extend_from_slice(pcm));
            fallback_or_error("audio", native, fallback, None)?;
            Ok(samples)
        }
    }
}

#[derive(Debug)]
enum DecodeFailure {
    Failed(String),
    Limit,
}

impl From<String> for DecodeFailure {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

impl fmt::Display for DecodeFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Failed(message) => f.write_str(message),
            Self::Limit => f.write_str("audio exceeds the duration limit"),
        }
    }
}

fn limit_error(max_samples: usize) -> Error {
    let seconds = max_samples as f64 / f64::from(SAMPLE_RATE);
    Error::Limit(format!("audio is longer than {seconds:.1} seconds"))
}

fn fallback_or_error(
    source: &str,
    native: String,
    fallback: Result<Option<()>, FallbackError>,
    max_samples: Option<usize>,
) -> Result<(), Error> {
    match fallback {
        Ok(Some(())) => Ok(()),
        Ok(None) => Err(Error::Audio(format!(
            "{source}: {native}; ffmpeg not found"
        ))),
        Err(FallbackError::Limit) => Err(limit_error(max_samples.unwrap_or(0))),
        Err(FallbackError::Failed(error)) => {
            Err(Error::Audio(format!("{source}: {native}; {error}")))
        }
    }
}

fn decode_native(
    source: Box<dyn MediaSource + '_>,
    extension: Option<&str>,
    max_samples: Option<usize>,
    sink: Sink<'_>,
) -> Result<(), DecodeFailure> {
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

    let is_mp4 = format.format_info().format == FORMAT_ID_ISOMP4;
    let single_track = format.tracks().len() == 1;
    let media_duration = format.media_info().duration;
    let media_time_base = format.media_info().time_base;
    let (track_id, mut params, delay, time_base) = {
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
    if is_mp4 && params.codec == CODEC_ID_OPUS {
        normalize_mp4_opus_head(&mut params);
    }
    let mut decoder = CODECS
        .make_audio_decoder(&params, &AudioDecoderOptions::default())
        .map_err(|error| format!("codec: {error}"))?;

    let mut pending_packet = Vec::new();
    let mut output: Option<OutputSink> = None;
    let mut pre_skip_remaining = 0usize;
    let mut mp4_limit = None;
    let mut fed_frames = 0usize;
    let mut decoded_frames = 0usize;
    let mut interleaved = Vec::new();
    let mut rate = 0u32;
    let mut channels = 0usize;
    let mut fine_timebase = false;
    let mut last_packet_dur = Duration::ZERO;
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
                return Err(DecodeFailure::Failed(
                    "chained streams are not supported".to_string(),
                ));
            }
            Err(error) => return Err(format!("read packet: {error}").into()),
        };
        if packet.track_id != track_id {
            continue;
        }
        let buffer = match decoder.decode(&packet) {
            Ok(buffer) => buffer,
            Err(SymphoniaError::DecodeError(_)) | Err(SymphoniaError::IoError(_)) => continue,
            Err(error) => return Err(format!("decode packet: {error}").into()),
        };
        let buffer_rate = buffer.spec().rate();
        let buffer_channels = buffer.spec().channels().count();
        if rate == 0 {
            rate = buffer_rate;
            channels = buffer_channels;
            if rate == 0 || channels == 0 {
                return Err(DecodeFailure::Failed(
                    "audio has no sample rate or channels".to_string(),
                ));
            }
            fine_timebase = fine_time_base(time_base, rate);
            pre_skip_remaining = if params.codec == CODEC_ID_OPUS {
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
            // Symphonia's MP4 demuxer does not expose Opus end padding on the track;
            // the movie duration is only the audio duration for non-fragmented single-track files.
            mp4_limit = if is_mp4 && single_track && params.codec == CODEC_ID_OPUS {
                media_duration
                    .filter(|duration| !duration.is_zero())
                    .and_then(|duration| frames_for_duration(duration, media_time_base, rate))
                    .filter(|&frames| frames > 0)
            } else {
                None
            };
            output = Some(OutputSink::new(rate, max_samples)?);
        } else if rate != buffer_rate || channels != buffer_channels {
            return Err(DecodeFailure::Failed(
                "audio format changes mid-stream".to_string(),
            ));
        }
        let mut keep = buffer.frames();
        if fine_timebase
            && !packet.dur.is_zero()
            && let Some(valid_frames) = frames_for_duration(packet.dur, time_base, rate)
        {
            keep = keep.min(valid_frames);
        }
        if keep == 0 {
            continue;
        }
        if let Some(max_samples) = max_samples
            && u128::try_from(decoded_frames).unwrap_or(u128::MAX)
                + u128::try_from(keep).unwrap_or(u128::MAX)
                > u128::from(max_input_frames(max_samples, rate))
        {
            return Err(DecodeFailure::Limit);
        }
        decoded_frames = decoded_frames.saturating_add(keep);
        if !pending_packet.is_empty() {
            emit_frames(
                &mut output,
                &mut pre_skip_remaining,
                mp4_limit,
                &mut fed_frames,
                &pending_packet,
                sink,
            )?;
            pending_packet.clear();
        }
        let slice = buffer.slice(..keep);
        last_packet_dur = packet.dur;
        interleaved.resize(slice.samples_interleaved(), 0.0);
        slice.copy_to_slice_interleaved(&mut interleaved);
        pending_packet.reserve(keep);
        for frame in interleaved.chunks_exact(channels) {
            let sum: f32 = frame.iter().sum();
            pending_packet.push(sum / channels as f32);
        }
    }

    if rate == 0 {
        return Err(DecodeFailure::Failed("no decodable audio".to_string()));
    }
    if !fine_timebase
        && !pending_packet.is_empty()
        && !last_packet_dur.is_zero()
        && let Some(valid_frames) = frames_for_duration(last_packet_dur, time_base, rate)
        && valid_frames < pending_packet.len()
    {
        pending_packet.truncate(valid_frames);
    }
    if !pending_packet.is_empty() {
        emit_frames(
            &mut output,
            &mut pre_skip_remaining,
            mp4_limit,
            &mut fed_frames,
            &pending_packet,
            sink,
        )?;
    }
    output.expect("rate set").finish(sink)
}

fn emit_frames(
    output: &mut Option<OutputSink>,
    pre_skip_remaining: &mut usize,
    mp4_limit: Option<usize>,
    fed_frames: &mut usize,
    mut frames: &[f32],
    sink: Sink<'_>,
) -> Result<(), DecodeFailure> {
    let output = output.as_mut().expect("rate started before emitting");
    if *pre_skip_remaining > 0 {
        let skip = (*pre_skip_remaining).min(frames.len());
        *pre_skip_remaining -= skip;
        frames = &frames[skip..];
    }
    if let Some(limit) = mp4_limit {
        let remaining = limit.saturating_sub(*fed_frames);
        if remaining == 0 {
            return Ok(());
        }
        if frames.len() > remaining {
            frames = &frames[..remaining];
        }
    }
    *fed_frames = (*fed_frames).saturating_add(frames.len());
    if !frames.is_empty() {
        output.push(frames, sink)?;
    }
    Ok(())
}

/// Resamples to 16 kHz and passes samples on, counting them against the limit.
struct OutputSink {
    written: usize,
    max_samples: Option<usize>,
    pending: Vec<f32>,
    resampler: Option<Fft<f32>>,
    delay_left: usize,
    ratio: f64,
    input_frames: usize,
}

impl OutputSink {
    fn new(rate: u32, max_samples: Option<usize>) -> Result<Self, DecodeFailure> {
        if !(8_000..=192_000).contains(&rate) {
            return Err(DecodeFailure::Failed(format!(
                "unsupported sample rate {rate}"
            )));
        }
        let mut output = Self {
            written: 0,
            max_samples,
            pending: Vec::new(),
            resampler: None,
            delay_left: 0,
            ratio: 1.0,
            input_frames: 0,
        };
        if rate != SAMPLE_RATE {
            let resampler = Fft::<f32>::new(
                rate as usize,
                SAMPLE_RATE as usize,
                1024,
                1,
                FixedSync::Both,
            )
            .map_err(|error| DecodeFailure::Failed(format!("resampler: {error}")))?;
            output.delay_left = resampler.output_delay();
            output.ratio = resampler.resample_ratio();
            output.resampler = Some(resampler);
        }
        Ok(output)
    }

    fn write(&mut self, samples: &[f32], sink: Sink<'_>) -> Result<(), DecodeFailure> {
        if samples.is_empty() {
            return Ok(());
        }
        self.written = self.written.saturating_add(samples.len());
        if self.max_samples.is_some_and(|max| self.written > max) {
            return Err(DecodeFailure::Limit);
        }
        sink(&sanitize(samples));
        Ok(())
    }

    fn push(&mut self, samples: &[f32], sink: Sink<'_>) -> Result<(), DecodeFailure> {
        let Some(resampler) = self.resampler.as_ref() else {
            return self.write(samples, sink);
        };
        let chunk = resampler.input_frames_next();
        self.input_frames = self.input_frames.saturating_add(samples.len());
        self.pending.extend_from_slice(samples);
        let pending = std::mem::take(&mut self.pending);
        let mut chunks = pending.chunks_exact(chunk);
        for input in chunks.by_ref() {
            self.process_chunk(input, None, usize::MAX, sink)?;
        }
        self.pending.extend_from_slice(chunks.remainder());
        Ok(())
    }

    /// Resample one chunk, writing at most `max_output` samples of it.
    fn process_chunk(
        &mut self,
        input: &[f32],
        partial_len: Option<usize>,
        max_output: usize,
        sink: Sink<'_>,
    ) -> Result<(), DecodeFailure> {
        let resampler = self.resampler.as_mut().expect("fft resampler");
        let adapter = InterleavedSlice::new(input, 1, input.len())
            .map_err(|error| DecodeFailure::Failed(format!("resampler input: {error}")))?;
        let indexing = partial_len.map(|len| Indexing::new().partial_len(len));
        let chunk = resampler
            .process(&adapter, indexing.as_ref())
            .map_err(|error| DecodeFailure::Failed(format!("resample: {error}")))?;
        let data = chunk.take_data();
        let skip = self.delay_left.min(data.len());
        self.delay_left -= skip;
        let data = &data[skip..];
        self.write(&data[..data.len().min(max_output)], sink)
    }

    /// Flush the resampler, so the output is as long as the input.
    fn finish(mut self, sink: Sink<'_>) -> Result<(), DecodeFailure> {
        let Some(resampler) = self.resampler.as_ref() else {
            return Ok(());
        };
        let zeros = vec![0.0f32; resampler.input_frames_next()];
        let desired = (self.ratio * self.input_frames as f64).ceil() as usize;
        let tail = std::mem::take(&mut self.pending);
        if !tail.is_empty() {
            let left = desired.saturating_sub(self.written);
            self.process_chunk(&tail, Some(tail.len()), left, sink)?;
        }
        while self.written < desired {
            let left = desired - self.written;
            self.process_chunk(&zeros, Some(0), left, sink)?;
        }
        Ok(())
    }
}

// Allow codec delay and end-padding trims before checking the exact duration after
// decoding. Extra decoded audio stays bounded to a few seconds over the limit.
fn max_input_frames(max_samples: usize, rate: u32) -> u64 {
    const SLACK_SECONDS: u32 = 5;
    let max_output = u128::try_from(max_samples)
        .unwrap_or(u128::MAX)
        .saturating_add(u128::from(SAMPLE_RATE) * u128::from(SLACK_SECONDS));
    let frames = max_output.saturating_mul(u128::from(rate)) / u128::from(SAMPLE_RATE);
    u64::try_from(frames).unwrap_or(u64::MAX)
}

fn fine_time_base(time_base: Option<TimeBase>, rate: u32) -> bool {
    time_base.is_some_and(|time_base| {
        u128::from(time_base.numer.get()) * u128::from(rate) <= u128::from(time_base.denom.get())
    })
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

fn normalize_mp4_opus_head(params: &mut AudioCodecParameters) {
    // Symphonia's MP4 dOps atom keeps these multi-byte OpusHead fields big-endian.
    let Some(extra) = params.extra_data.as_deref_mut() else {
        return;
    };
    if extra.len() >= 18 && extra.starts_with(b"OpusHead") {
        extra[10..12].reverse();
        extra[12..16].reverse();
        extra[16..18].reverse();
    }
}

fn opus_pre_skip(params: &AudioCodecParameters) -> Option<u16> {
    let extra = params.extra_data.as_ref()?;
    if extra.len() >= 12 && extra.starts_with(b"OpusHead") {
        Some(u16::from_le_bytes([extra[10], extra[11]]))
    } else {
        None
    }
}

#[cfg(test)]
fn resample(samples: Vec<f32>, rate: u32) -> Result<Vec<f32>, String> {
    let mut out = Vec::new();
    let mut sink = |pcm: &[f32]| out.extend_from_slice(pcm);
    let mut output = OutputSink::new(rate, None).map_err(|error| error.to_string())?;
    output
        .push(&samples, &mut sink)
        .and_then(|()| output.finish(&mut sink))
        .map_err(|error| error.to_string())?;
    Ok(out)
}

fn sanitize(samples: &[f32]) -> Vec<f32> {
    samples
        .iter()
        .map(|sample| {
            if sample.is_finite() {
                sample.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        })
        .collect()
}

enum FallbackError {
    Failed(String),
    Limit,
}

impl From<String> for FallbackError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

fn decode_with_ffmpeg_file(
    path: &Path,
    max_samples: Option<usize>,
    sink: Sink<'_>,
) -> Result<Option<()>, FallbackError> {
    check_manifest_file(path)?;
    run_ffmpeg(path, max_samples, sink)
}

fn decode_with_ffmpeg_bytes(bytes: &[u8], sink: Sink<'_>) -> Result<Option<()>, FallbackError> {
    check_manifest_bytes(bytes)?;
    let temp = write_temp_file(bytes)
        .map_err(|error| FallbackError::Failed(format!("temp file: {error}")))?;
    run_ffmpeg(&temp.path, None, sink)
}

fn check_manifest_file(path: &Path) -> Result<(), String> {
    let file = File::open(path).map_err(|error| format!("open input: {error}"))?;
    let head = read_manifest_prefix(std::io::BufReader::new(file))
        .map_err(|error| format!("read input: {error}"))?;
    check_manifest(&head)
}

fn check_manifest_bytes(bytes: &[u8]) -> Result<(), String> {
    let head =
        read_manifest_prefix(Cursor::new(bytes)).map_err(|error| format!("read input: {error}"))?;
    check_manifest(&head)
}

fn read_manifest_prefix(mut reader: impl Read) -> std::io::Result<Vec<u8>> {
    let mut head = Vec::with_capacity(64);
    let mut bom = 0u8;
    let mut byte = [0u8; 1];
    while head.len() < 64 {
        if reader.read(&mut byte)? == 0 {
            if bom >= 1 {
                head.push(0xEF);
            }
            if bom == 2 {
                head.push(0xBB);
            }
            break;
        }
        let current = byte[0];
        if bom == 1 {
            if current == 0xBB {
                bom = 2;
                continue;
            }
            head.push(0xEF);
            bom = 0;
        } else if bom == 2 {
            if current == 0xBF {
                bom = 0;
                continue;
            }
            head.extend_from_slice(&[0xEF, 0xBB]);
            bom = 0;
        }
        if head.is_empty() && current.is_ascii_whitespace() {
            continue;
        }
        if head.is_empty() && current == 0xEF {
            bom = 1;
            continue;
        }
        head.push(current);
    }
    Ok(head)
}

fn check_manifest(prefix: &[u8]) -> Result<(), String> {
    let prefix = prefix.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(prefix);
    let start = prefix
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(prefix.len());
    let bytes = &prefix[start..];
    let starts =
        |text: &[u8]| bytes.len() >= text.len() && bytes[..text.len()].eq_ignore_ascii_case(text);
    if bytes.first() == Some(&b'<')
        || starts(b"#EXTM3U")
        || starts(b"ffconcat")
        || starts(b"[playlist]")
    {
        return Err("playlist or manifest inputs are not supported".to_string());
    }
    Ok(())
}

fn ffmpeg_input_path(path: &Path) -> Result<PathBuf, String> {
    if path.is_absolute() {
        return Ok(path.to_path_buf());
    }
    let current = std::env::current_dir().map_err(|error| format!("current directory: {error}"))?;
    Ok(current.join(path))
}

fn run_ffmpeg(
    path: &Path,
    max_samples: Option<usize>,
    sink: Sink<'_>,
) -> Result<Option<()>, FallbackError> {
    let input = ffmpeg_input_path(path)?;
    let mut command = Command::new("ffmpeg");
    command
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-nostdin",
            "-i",
        ])
        .arg(&input)
        .args(["-vn", "-map", "0:a:0", "-ac", "1", "-ar"])
        .arg(SAMPLE_RATE.to_string())
        .args(["-f", "f32le", "-acodec", "pcm_f32le", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("cannot run ffmpeg: {error}").into()),
    };
    let mut stderr = match child.stderr.take() {
        Some(mut pipe) => {
            match thread::Builder::new()
                .name("ffmpeg-stderr".into())
                .spawn(move || {
                    // Keep the first errors only: a damaged file can log one per packet.
                    let mut message = Vec::new();
                    let _ = pipe.by_ref().take(4096).read_to_end(&mut message);
                    let _ = io::copy(&mut pipe, &mut io::sink());
                    String::from_utf8_lossy(&message).into_owned()
                }) {
                Ok(handle) => Some(handle),
                Err(error) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("start stderr reader: {error}").into());
                }
            }
        }
        None => None,
    };
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| FallbackError::Failed("ffmpeg has no stdout".to_string()))?;
    if let Err(error) = read_ffmpeg_stream(&mut stdout, max_samples, sink) {
        let _ = child.kill();
        let _ = child.wait();
        if let Some(handle) = stderr.take() {
            let _ = handle.join();
        }
        return Err(error);
    }
    let status = child
        .wait()
        .map_err(|error| FallbackError::Failed(format!("wait ffmpeg: {error}")))?;
    let message = stderr
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    if !status.success() {
        return Err(format!("ffmpeg failed: {}", message.trim()).into());
    }
    Ok(Some(()))
}

fn read_ffmpeg_stream(
    reader: &mut impl Read,
    max_samples: Option<usize>,
    sink: Sink<'_>,
) -> Result<(), FallbackError> {
    let mut total = 0usize;
    let mut buffer = [0u8; 16 * 1024];
    let mut filled = 0;
    loop {
        let read = match reader.read(&mut buffer[filled..]) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(format!("read ffmpeg output: {error}").into()),
        };
        filled += read;
        let complete = filled / 4 * 4;
        let samples: Vec<f32> = buffer[..complete]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|sample| f32::from_le_bytes(*sample))
            .collect();
        buffer.copy_within(complete..filled, 0);
        filled -= complete;
        total += samples.len();
        if max_samples.is_some_and(|max| total > max) {
            return Err(FallbackError::Limit);
        }
        if !samples.is_empty() {
            sink(&sanitize(&samples));
        }
    }
    if filled > 0 {
        return Err("ffmpeg returned truncated audio".to_string().into());
    }
    Ok(())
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
    use std::io::{Seek, SeekFrom};
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;

    struct CountingSource {
        inner: Cursor<Vec<u8>>,
        read: Arc<AtomicUsize>,
    }

    impl Read for CountingSource {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let read = self.inner.read(buf)?;
            self.read.fetch_add(read, Ordering::Relaxed);
            Ok(read)
        }
    }

    impl Seek for CountingSource {
        fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
            self.inner.seek(pos)
        }
    }

    impl MediaSource for CountingSource {
        fn is_seekable(&self) -> bool {
            true
        }

        fn byte_len(&self) -> Option<u64> {
            Some(self.inner.get_ref().len() as u64)
        }
    }

    fn silence_wav(sample_rate: u32, seconds: u32) -> Vec<u8> {
        let data_size = seconds * sample_rate * 2;
        let mut wav = Vec::with_capacity(44 + data_size as usize);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_size).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&sample_rate.to_le_bytes());
        wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_size.to_le_bytes());
        wav.resize(44 + data_size as usize, 0);
        wav
    }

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

    fn native_fixture(name: &str) -> Vec<f32> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/audio")
            .join(name);
        let extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase);
        let file = std::fs::File::open(&path).unwrap();
        let mut samples = Vec::new();
        decode_native(Box::new(file), extension.as_deref(), None, &mut |pcm| {
            samples.extend_from_slice(pcm);
        })
        .unwrap_or_else(|error| panic!("{name}: {error}"));
        samples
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

    #[test]
    fn decodes_all_supported_formats_natively() {
        let wav = native_fixture("sample.wav");
        assert_eq!(wav.len(), 24_000);
        for (name, max_delta, aligned) in [
            ("sample.wav", 0, true),
            ("sample.mp3", 0, true),
            ("sample.m4a", 700, false),
            ("sample.flac", 0, true),
            ("sample.ogg", 0, true),
            ("sample.opus", 0, true),
            ("sample.webm", 8, true),
            ("sample.mp4", 0, true),
            ("sample-fragmented.mp4", 300, true),
            ("sample-multitrack.mp4", 300, true),
            ("sample-2.5ms.webm", 8, true),
            ("sample-vorbis.webm", 8, true),
        ] {
            let samples = native_fixture(name);
            let delta = samples.len().abs_diff(24_000);
            assert!(delta <= max_delta, "{name}: {} samples", samples.len());
            if aligned {
                assert!(correlation(&wav, &samples) > 0.99, "{name}: misaligned");
            }
        }
    }

    #[test]
    fn rejects_playlists_and_manifests() {
        for bad in [
            b"#EXTM3U\n".as_slice(),
            b"\xEF\xBB\xBF#EXTM3U\n",
            b" \n\tffconcat version 1.0\n",
            b"<?xml version=\"1.0\"?><MPD></MPD>",
            b"<MPD></MPD>",
            b"[playlist]\nFile1=song.mp3\n",
        ] {
            assert!(check_manifest(bad).is_err());
        }
        assert!(check_manifest(b"RIFF....WAVE").is_ok());
        assert!(check_manifest(b"ID3\x04").is_ok());
    }

    #[test]
    fn resolves_relative_ffmpeg_path() {
        let path = ffmpeg_input_path(std::path::Path::new("relative.wma")).unwrap();
        assert!(path.is_absolute());
        assert_eq!(path.file_name().unwrap(), "relative.wma");
        #[cfg(not(windows))]
        {
            let path = ffmpeg_input_path(std::path::Path::new("a:b.wma")).unwrap();
            assert!(path.is_absolute());
            assert_eq!(path.file_name().unwrap(), "a:b.wma");
        }
    }

    #[test]
    fn rejects_whitespace_padded_manifests() {
        for marker in [b"<MPD></MPD>".as_slice(), b"#EXTM3U\n"] {
            let mut padded = vec![b' '; 5000];
            padded.extend_from_slice(marker);
            assert!(check_manifest_bytes(&padded).is_err());
            let head = read_manifest_prefix(Cursor::new(&padded)).unwrap();
            assert!(check_manifest(&head).is_err());
        }
    }

    #[test]
    fn decodes_live_webm_natively() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/audio/sample-no-duration.webm");
        let file = std::fs::File::open(&path).unwrap();
        let mut samples = Vec::new();
        decode_native(Box::new(file), Some("webm"), None, &mut |pcm| {
            samples.extend_from_slice(pcm);
        })
        .unwrap();
        assert!(samples.len() > 23_000, "{} samples", samples.len());
    }

    #[test]
    fn stops_native_decode_early_at_duration_limit() {
        let wav = silence_wav(SAMPLE_RATE, 20);
        let total = wav.len();
        let read = Arc::new(AtomicUsize::new(0));
        let source = CountingSource {
            inner: Cursor::new(wav),
            read: Arc::clone(&read),
        };
        let result = decode_native(
            Box::new(source),
            Some("wav"),
            Some(SAMPLE_RATE as usize),
            &mut |_| {},
        );
        assert!(matches!(result, Err(DecodeFailure::Limit)), "{result:?}");
        let read = read.load(Ordering::Relaxed);
        assert!(read < total, "read {read} of {total} bytes");
        assert!(
            read < 250_000,
            "read too much before stopping: {read} bytes"
        );
    }

    #[test]
    fn stops_high_rate_decode_early_at_duration_limit() {
        let wav = silence_wav(192_000, 20);
        let total = wav.len();
        let read = Arc::new(AtomicUsize::new(0));
        let source = CountingSource {
            inner: Cursor::new(wav),
            read: Arc::clone(&read),
        };
        let result = decode_native(
            Box::new(source),
            Some("wav"),
            Some(SAMPLE_RATE as usize),
            &mut |_| {},
        );
        assert!(matches!(result, Err(DecodeFailure::Limit)), "{result:?}");
        let read = read.load(Ordering::Relaxed);
        assert!(read < total, "read {read} of {total} bytes");
        assert!(
            read < 3_000_000,
            "read too much before stopping: {read} bytes"
        );
    }

    #[test]
    fn rejects_unsupported_sample_rate_early() {
        let wav = silence_wav(655_350, 1);
        let source = CountingSource {
            inner: Cursor::new(wav),
            read: Arc::new(AtomicUsize::new(0)),
        };
        let result = decode_native(
            Box::new(source),
            Some("wav"),
            Some(SAMPLE_RATE as usize),
            &mut |_| {},
        );
        match result {
            Err(DecodeFailure::Failed(message)) => {
                assert!(
                    message.contains("unsupported sample rate 655350"),
                    "{message}"
                );
            }
            other => panic!("unexpected result: {other:?}"),
        }
    }

    #[test]
    fn stops_reading_ffmpeg_stream_at_duration_limit() {
        struct CountingReader {
            inner: Cursor<Vec<u8>>,
            read: Arc<AtomicUsize>,
        }

        impl Read for CountingReader {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                let read = self.inner.read(buf)?;
                self.read.fetch_add(read, Ordering::Relaxed);
                Ok(read)
            }
        }

        let bytes = vec![0u8; 20 * SAMPLE_RATE as usize * 4];
        let total = bytes.len();
        let read = Arc::new(AtomicUsize::new(0));
        let mut reader = CountingReader {
            inner: Cursor::new(bytes),
            read: Arc::clone(&read),
        };
        let result = read_ffmpeg_stream(&mut reader, Some(SAMPLE_RATE as usize), &mut |_| {});
        assert!(matches!(result, Err(FallbackError::Limit)));
        let read = read.load(Ordering::Relaxed);
        assert!(read < total, "read {read} of {total} bytes");
        assert!(
            read < 200_000,
            "read too much before stopping: {read} bytes"
        );
    }

    #[test]
    fn long_audio_streams_the_same_samples_without_buffering() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/audio");
        for name in ["sample.mp3", "sample.wav", "sample.opus", "sample.m4a"] {
            let path = dir.join(name);
            let whole = decode_file(&path).unwrap();
            let audio = AudioFile::open_with_buffer(&path, None, 1_000).unwrap();
            assert!(audio.buffer.is_none(), "{name}: buffered");
            assert_eq!(audio.samples(), whole.len(), "{name}");
            let mut largest = 0;
            let mut streamed = Vec::new();
            audio
                .stream(&mut |pcm| {
                    largest = largest.max(pcm.len());
                    streamed.extend_from_slice(pcm);
                })
                .unwrap();
            assert!(
                largest < whole.len() / 2,
                "{name}: {largest} samples at once"
            );
            assert!(streamed == whole, "{name}: streamed samples differ");
            assert!(audio.to_pcm().unwrap() == whole, "{name}: to_pcm differs");
        }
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
