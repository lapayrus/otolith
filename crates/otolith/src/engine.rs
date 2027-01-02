use std::path::PathBuf;

use tinyasr::lid::Model as LidModel;
use tinyasr::{DEFAULT_BEAM, DEFAULT_CONTEXT_SCORE, Models, Transcription};

use crate::decode::AudioFile;
use crate::error::Error;
use crate::result::{Transcript, Word};

const PUSH_CHUNK_SAMPLES: usize = 64_000;

/// Model files as bytes for [`Engine::from_bytes`].
#[derive(Clone, Copy, Debug, Default)]
pub struct EngineFiles<'a> {
    /// The recognizer model (`.tzf`, uncompressed) with VAD.
    pub asr: &'a [u8],
    /// `silero_vad.onnx`.
    pub vad: &'a [u8],
    /// Optional `tinylid.bin` language detection model.
    pub language: Option<&'a [u8]>,
    /// Optional `tinypar.tpar` paragraph model.
    pub paragraphs: Option<&'a [u8]>,
}

/// Model file paths for [`Engine::from_files`].
#[derive(Clone, Debug, Default)]
pub struct EnginePaths {
    /// The recognizer model (`.tzf`, uncompressed).
    pub asr: PathBuf,
    /// `silero_vad.onnx`.
    pub vad: PathBuf,
    /// Optional `tinylid.bin` language detection model.
    pub language: Option<PathBuf>,
    /// Optional `tinypar.tpar` paragraph model.
    pub paragraphs: Option<PathBuf>,
}

/// A language detected among enabled languages.
#[derive(Clone, Debug, PartialEq)]
pub struct DetectedLanguage {
    pub language: String,
    pub probability: f32,
}

/// Transcription options.
#[derive(Clone, Debug)]
pub struct Options {
    /// Language code to recognize in. `None` detects the language with the
    /// loaded language model among the loaded model's languages.
    pub language: Option<String>,
    /// Beam width; 1 is greedy and fastest.
    pub beam: usize,
    /// Custom vocabulary phrases that bias decoding toward these terms.
    pub vocabulary: Vec<String>,
    /// Per-token bonus for vocabulary phrases; non-positive uses the engine
    /// default.
    pub vocabulary_score: f32,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            language: None,
            beam: DEFAULT_BEAM,
            vocabulary: Vec::new(),
            vocabulary_score: DEFAULT_CONTEXT_SCORE,
        }
    }
}

impl Options {
    /// Set the language to recognize in.
    pub fn language(mut self, language: impl Into<String>) -> Self {
        self.language = Some(language.into());
        self
    }

    /// Set the beam width.
    pub fn beam(mut self, beam: usize) -> Self {
        self.beam = beam;
        self
    }

    /// Set custom vocabulary phrases.
    pub fn vocabulary<I, S>(mut self, vocabulary: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.vocabulary = vocabulary.into_iter().map(Into::into).collect();
        self
    }

    /// Set the vocabulary phrase bonus.
    pub fn vocabulary_score(mut self, score: f32) -> Self {
        self.vocabulary_score = score;
        self
    }
}

/// A loaded offline speech recognizer.
///
/// This is the extension point for local models: the CLI, `otolith serve` and
/// the Laravel packages only use this trait, so a new engine implements it and
/// is added to [`crate::ModelManager::load`]. Online services do not belong
/// here; they are drivers in the Laravel packages.
pub trait Recognizer: Send + Sync {
    /// Transcribe mono 16 kHz `f32` samples in `[-1, 1]`.
    ///
    /// Return an error for a language the model cannot recognize. Beam width
    /// and vocabulary are hints that an engine without them may ignore.
    fn transcribe(&self, pcm: &[f32], options: &Options) -> Result<Transcript, Error>;

    /// Transcribe a checked audio file. Engines that accept audio in pieces
    /// should override this, so long recordings are not held in memory.
    fn transcribe_file(&self, audio: &AudioFile, options: &Options) -> Result<Transcript, Error> {
        self.transcribe(&audio.to_pcm()?, options)
    }
}

impl Recognizer for Engine {
    fn transcribe(&self, pcm: &[f32], options: &Options) -> Result<Transcript, Error> {
        Engine::transcribe(self, pcm, options)
    }

    fn transcribe_file(&self, audio: &AudioFile, options: &Options) -> Result<Transcript, Error> {
        Engine::transcribe_file(self, audio, options)
    }
}

/// The built-in tinyasr recognizer and optional language/paragraph models.
pub struct Engine {
    models: Models,
    lid: Option<LidModel>,
}

impl Engine {
    /// Load an [`Engine`] from in-memory model bytes.
    pub fn from_bytes(files: EngineFiles<'_>) -> Result<Self, Error> {
        let mut models = Models::load(tinyasr::Files {
            asr: files.asr,
            vad: files.vad,
        })
        .map_err(|error| Error::Model(format!("asr/vad model: {error}")))?;
        if let Some(paragraphs) = files.paragraphs {
            models
                .set_para(Some(paragraphs))
                .map_err(|error| Error::Model(format!("paragraph model: {error}")))?;
        }
        let lid = match files.language {
            Some(bytes) => Some(load_lid(bytes, files.vad)?),
            None => None,
        };
        Ok(Self { models, lid })
    }

    /// Load an [`Engine`] from model file paths.
    pub fn from_files(paths: EnginePaths) -> Result<Self, Error> {
        let mut models = Models::load_file(&paths.asr, &paths.vad)
            .map_err(|error| Error::Model(format!("asr/vad model: {error}")))?;
        if let Some(paragraphs) = &paths.paragraphs {
            models
                .set_para_file(Some(paragraphs))
                .map_err(|error| Error::Model(format!("paragraph model: {error}")))?;
        }
        let lid = match &paths.language {
            Some(path) => {
                let model = LidModel::from_file(path).map_err(|error| {
                    Error::Model(format!("language model {}: {error}", path.display()))
                })?;
                let vad = std::fs::read(&paths.vad).map_err(|error| {
                    Error::Model(format!("VAD model {}: {error}", paths.vad.display()))
                })?;
                Some(bind_lid_vad(model, &vad)?)
            }
            None => None,
        };
        Ok(Self { models, lid })
    }

    /// Set the number of threads used for decoding.
    pub fn set_threads(&mut self, threads: usize) {
        self.models.set_threads(threads);
        if let Some(lid) = &mut self.lid {
            lid.set_threads(threads);
        }
    }

    /// The languages the loaded recognizer supports.
    pub fn languages(&self) -> Vec<&str> {
        self.models.langs()
    }

    /// Detect the spoken language among `enabled` with the loaded language
    /// model. Returns `Ok(None)` when no speech or no candidate is detected.
    pub fn detect_language(
        &self,
        pcm: &[f32],
        enabled: &[&str],
    ) -> Result<Option<DetectedLanguage>, Error> {
        let lid = self
            .lid
            .as_ref()
            .ok_or_else(|| Error::Language("no language model loaded".to_string()))?;
        if enabled.is_empty() {
            return Err(Error::Language("no enabled languages given".to_string()));
        }
        Ok(lid
            .detect(pcm, enabled)
            .map(|(language, probability)| DetectedLanguage {
                language,
                probability,
            }))
    }

    /// Transcribe mono 16 kHz `f32` samples in `[-1, 1]`.
    pub fn transcribe(&self, pcm: &[f32], options: &Options) -> Result<Transcript, Error> {
        let language = match &options.language {
            Some(language) => language.clone(),
            None => {
                let enabled = self.languages();
                let detected = self.detect_language(pcm, &enabled)?.ok_or_else(|| {
                    Error::Language("no language detected among enabled languages".to_string())
                })?;
                detected.language
            }
        };
        self.run(&language, options, |sink| {
            sink(pcm);
            Ok(())
        })
    }

    /// Transcribe a checked audio file. With a language set, the audio is
    /// streamed; detecting the language needs the whole recording in memory.
    pub fn transcribe_file(
        &self,
        audio: &AudioFile,
        options: &Options,
    ) -> Result<Transcript, Error> {
        match &options.language {
            Some(language) => self.run(language, options, |sink| audio.stream(sink)),
            None => self.transcribe(&audio.to_pcm()?, options),
        }
    }

    fn run(
        &self,
        language: &str,
        options: &Options,
        feed: impl FnOnce(&mut dyn FnMut(&[f32])) -> Result<(), Error>,
    ) -> Result<Transcript, Error> {
        let mut transcriber =
            Transcription::new(&self.models, language, options.beam).map_err(Error::Language)?;
        let resolved_language = transcriber.lang().to_string();
        if !options.vocabulary.is_empty() {
            let phrases: Vec<&str> = options.vocabulary.iter().map(String::as_str).collect();
            transcriber.set_context_phrases(&phrases, options.vocabulary_score);
        }

        let mut words = Vec::new();
        feed(&mut |pcm| {
            for chunk in pcm.chunks(PUSH_CHUNK_SAMPLES) {
                transcriber.push(chunk);
                for piece in transcriber.by_ref() {
                    words.extend(piece.into_iter().map(word));
                }
            }
        })?;
        transcriber.finish();
        for piece in transcriber {
            words.extend(piece.into_iter().map(word));
        }

        Ok(Transcript::new(words).with_language(resolved_language))
    }
}

fn load_lid(bytes: &[u8], vad: &[u8]) -> Result<LidModel, Error> {
    let model = LidModel::from_bytes(bytes)
        .map_err(|error| Error::Model(format!("language model: {error}")))?;
    bind_lid_vad(model, vad)
}

fn bind_lid_vad(mut model: LidModel, vad: &[u8]) -> Result<LidModel, Error> {
    model
        .set_vad(vad)
        .map_err(|error| Error::Model(format!("language model VAD: {error}")))?;
    Ok(model)
}

fn word(word: tinyasr::Word) -> Word {
    Word {
        text: word.text,
        start: word.start,
        end: word.end,
        join: word.join,
    }
}
