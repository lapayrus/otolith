//! Public Rust API for Otolith on top of `otolith-engine`.
//!
//! Audio input is mono 16 kHz `f32` samples in `[-1, 1]`. The crate returns a
//! [`Transcript`] with text, word timestamps, paragraphs and SRT/VTT subtitles,
//! supports custom vocabulary terms and detects the spoken language among the
//! languages enabled on the loaded model.

#![forbid(unsafe_code)]

mod engine;
mod error;
mod result;
mod subtitles;

pub use engine::{DetectedLanguage, Engine, EngineFiles, EnginePaths, Options};
pub use error::Error;
pub use result::{Paragraph, Transcript, Word};

/// Sample rate of all audio accepted by [`Engine::transcribe`].
pub const SAMPLE_RATE: u32 = tinyasr::SAMPLE_RATE;
