//! Speech-to-text for [Laravel for Rust](https://laravel.com/rust).
//!
//! Register [`OtolithServiceProvider`], then inject [`Otolith`]:
//!
//! ```no_run
//! use laravel::container::Inject;
//! use otolith_laravel::Otolith;
//!
//! pub async fn show(otolith: Inject<Otolith>) -> laravel::Result<String> {
//!     let transcript = otolith
//!         .file("storage/app/note.wav")
//!         .language("en")
//!         .transcribe()
//!         .await?;
//!
//!     Ok(transcript.text().to_owned())
//! }
//! ```
//!
//! `OTOLITH_DRIVER` selects who transcribes: `local` (the default, nothing
//! leaves the server), `ai:<provider>` with the `ai` feature, or a name
//! registered through [`RegistersOtolithDrivers`].

#![forbid(unsafe_code)]

#[cfg(feature = "ai")]
mod ai;
mod local;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures_util::future::BoxFuture;
use laravel::abort_with;
use laravel::config::{Config, Env, Section};
use laravel::container::{Container, Registrar};
use laravel::foundation::ServiceProvider;

#[cfg(feature = "ai")]
pub use ai::AiDriver;
pub use local::LocalDriver;
pub use otolith::{Options, Paragraph, Transcript, Word};

/// Package settings, read from the environment.
#[derive(Clone, Debug, Section)]
pub struct OtolithConfig {
    /// Default driver: `local`, `ai:<provider>` or a registered name.
    #[env("OTOLITH_DRIVER", default = "local")]
    pub driver: String,
    /// Default spoken language.
    #[env("OTOLITH_LANGUAGE", default = "en")]
    pub language: String,
    /// Model cache directory; `storage/app/otolith/models` when unset.
    #[env("OTOLITH_MODEL_DIR")]
    pub model_dir: Option<String>,
    /// Decoding threads per transcription.
    #[env("OTOLITH_THREADS")]
    pub threads: Option<usize>,
    /// Local transcriptions that may run at once; others wait.
    #[env("OTOLITH_MAX_JOBS", default = 2)]
    pub max_jobs: usize,
    /// Largest accepted audio file, for every driver.
    #[env("OTOLITH_MAX_FILE_BYTES", default = 104_857_600)]
    pub max_file_bytes: u64,
    /// Longest audio the local driver decodes.
    #[env("OTOLITH_MAX_DURATION", default = 3_600)]
    pub max_duration_seconds: usize,
}

/// Something that turns an audio file into a [`Transcript`]: a local model, an
/// online API or your own service.
pub trait Driver: Send + Sync {
    /// Transcribe the audio file at `path`.
    fn transcribe<'a>(
        &'a self,
        path: &'a Path,
        options: &'a Options,
    ) -> BoxFuture<'a, laravel::Result<Transcript>>;
}

/// Custom drivers registered by the application or other packages.
#[derive(Default)]
pub struct Drivers(BTreeMap<String, Arc<dyn Driver>>);

impl Drivers {
    /// Register `driver` under `name`, replacing any driver with that name,
    /// including `local`.
    pub fn extend(&mut self, name: impl Into<String>, driver: impl Driver + 'static) -> &mut Self {
        self.0.insert(name.into(), Arc::new(driver));
        self
    }
}

/// Adds `app.otolith_drivers()` to Laravel's [`Registrar`].
pub trait RegistersOtolithDrivers {
    /// The custom drivers, for `register` and `with_services` callbacks.
    fn otolith_drivers(&mut self) -> &mut Drivers;
}

impl RegistersOtolithDrivers for Registrar {
    fn otolith_drivers(&mut self) -> &mut Drivers {
        self.builder()
    }
}

/// The transcription service. Inject it with `Inject<Otolith>`.
pub struct Otolith {
    config: OtolithConfig,
    local: Arc<dyn Driver>,
    custom: Arc<Drivers>,
}

impl Otolith {
    /// Start transcribing the audio file at `path`.
    pub fn file(&self, path: impl Into<PathBuf>) -> PendingTranscription<'_> {
        PendingTranscription {
            otolith: self,
            path: path.into(),
            driver: self.config.driver.clone(),
            options: Options::default().language(&self.config.language),
        }
    }

    /// Find a driver by name.
    pub fn driver(&self, name: &str) -> laravel::Result<Arc<dyn Driver>> {
        if let Some(driver) = self.custom.0.get(name) {
            return Ok(Arc::clone(driver));
        }
        if name == "local" {
            return Ok(Arc::clone(&self.local));
        }
        #[cfg(feature = "ai")]
        if let Some(provider) = name.strip_prefix("ai:").filter(|name| !name.is_empty()) {
            return Ok(Arc::new(AiDriver::new(provider)));
        }
        #[cfg(not(feature = "ai"))]
        if name.starts_with("ai:") {
            return Err(abort_with(
                500,
                format!("The Otolith driver `{name}` needs otolith-laravel's `ai` feature."),
            ));
        }
        Err(abort_with(
            500,
            format!("The Otolith driver `{name}` is not registered."),
        ))
    }
}

/// A transcription being configured. Nothing runs until
/// [`transcribe`](Self::transcribe).
#[must_use = "call transcribe() to run the transcription"]
pub struct PendingTranscription<'a> {
    otolith: &'a Otolith,
    path: PathBuf,
    driver: String,
    options: Options,
}

impl PendingTranscription<'_> {
    /// Set the spoken language.
    pub fn language(mut self, language: impl Into<String>) -> Self {
        self.options.language = Some(language.into());
        self
    }

    /// Use another driver for this file. Online drivers upload the audio.
    pub fn driver(mut self, name: impl Into<String>) -> Self {
        self.driver = name.into();
        self
    }

    /// Bias recognition toward these phrases, where the driver supports it.
    pub fn vocabulary<I, S>(mut self, phrases: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.options = self.options.vocabulary(phrases);
        self
    }

    /// Run the transcription.
    pub async fn transcribe(self) -> laravel::Result<Transcript> {
        let driver = self.otolith.driver(&self.driver)?;
        let limit = self.otolith.config.max_file_bytes;
        let path = laravel::config().app.base_path.join(&self.path);
        let metadata = tokio::fs::metadata(&path).await?;
        if !metadata.is_file() {
            return Err(abort_with(422, "The audio path is not a regular file."));
        }
        let size = metadata.len();
        if size > limit {
            return Err(abort_with(
                413,
                format!("The audio file is {size} bytes; the limit is {limit} bytes."),
            ));
        }
        driver.transcribe(&path, &self.options).await
    }
}

/// Registers [`Otolith`] and its configuration.
pub struct OtolithServiceProvider;

impl ServiceProvider for OtolithServiceProvider {
    fn config(&self, config: &mut Config, env: &Env) {
        config.discover(env!("CARGO_CRATE_NAME"), env);
    }

    fn register(&self, app: &mut Registrar) {
        app.otolith_drivers();
        app.singleton(async |app: Container| {
            let config = app.config().section::<OtolithConfig>().clone();
            let model_dir = match &config.model_dir {
                Some(dir) => app.config().app.base_path.join(dir),
                None => app.config().app.storage_path("app/otolith/models"),
            };
            Ok(Otolith {
                local: Arc::new(LocalDriver::new(model_dir, &config)?),
                custom: app.resolve::<Drivers>().await?,
                config,
            })
        });
    }

    async fn boot(&self, app: &Container) -> laravel::Result<()> {
        let config = app.config().section::<OtolithConfig>();
        if config.max_jobs == 0 {
            return Err(abort_with(500, "OTOLITH_MAX_JOBS must be at least 1."));
        }
        if config.threads == Some(0) {
            return Err(abort_with(500, "OTOLITH_THREADS must be at least 1."));
        }
        // A misspelled driver stops the deploy, not the first request.
        app.resolve::<Otolith>().await?.driver(&config.driver)?;
        Ok(())
    }
}
