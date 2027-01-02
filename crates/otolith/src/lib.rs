//! Public Rust API for Otolith on top of `otolith-engine`.
//!
//! Audio input is mono 16 kHz `f32` samples in `[-1, 1]`. Use [`decode_file`]
//! or [`decode_bytes`] to decode audio files, then pass the samples to
//! [`Engine::transcribe`], or pass an [`AudioFile`] to
//! [`Engine::transcribe_file`] to keep long recordings out of memory. The crate returns a [`Transcript`] with text, word
//! timestamps, paragraphs and SRT/VTT subtitles, supports custom vocabulary
//! terms and detects the spoken language among the languages enabled on the
//! loaded model.

#![forbid(unsafe_code)]

mod decode;
mod engine;
mod error;
mod models;
mod result;
mod subtitles;

pub use decode::{AudioFile, decode_bytes, decode_file, decode_file_with_limit};
pub use engine::{DetectedLanguage, Engine, EngineFiles, EnginePaths, Options, Recognizer};
pub use error::Error;
pub use models::{ModelAsset, ModelCatalog, ModelManager, ModelSource};
pub use result::{Paragraph, Transcript, Word};

/// Sample rate of all audio accepted by [`Engine::transcribe`].
pub const SAMPLE_RATE: u32 = tinyasr::SAMPLE_RATE;
