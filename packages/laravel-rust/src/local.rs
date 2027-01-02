use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use futures_util::future::BoxFuture;
use laravel::abort_with;
use laravel::task;
use otolith::{
    Error, ModelManager, Options, Recognizer, SAMPLE_RATE, Transcript, decode_file_with_limit,
};
use tokio::sync::Semaphore;

use crate::{Driver, OtolithConfig};

/// Runs Otolith's pinned offline models inside the application's process.
///
/// Models download on first use and are verified. Only the most recently used
/// model stays in memory, so alternating languages reloads it.
pub struct LocalDriver {
    shared: Arc<Shared>,
    jobs: Arc<Semaphore>,
}

struct Shared {
    manager: ModelManager,
    threads: Option<usize>,
    max_samples: usize,
    loaded: Mutex<Option<(String, Arc<dyn Recognizer>)>>,
}

impl LocalDriver {
    /// Create the driver with its model cache in `model_dir`.
    pub fn new(model_dir: PathBuf, config: &OtolithConfig) -> laravel::Result<Self> {
        Ok(Self {
            shared: Arc::new(Shared {
                manager: ModelManager::new(model_dir)?,
                threads: config.threads,
                max_samples: config
                    .max_duration_seconds
                    .saturating_mul(SAMPLE_RATE as usize),
                loaded: Mutex::new(None),
            }),
            jobs: Arc::new(Semaphore::new(config.max_jobs)),
        })
    }
}

impl Shared {
    fn transcribe(&self, path: &Path, options: &Options) -> Result<Transcript, Error> {
        let language = options
            .language
            .as_deref()
            .ok_or_else(|| Error::Language("the local driver needs a language".to_string()))?;
        let asset = self.manager.catalog().asset_for_language(language)?;
        let pcm = decode_file_with_limit(path, self.max_samples)?;
        let recognizer = self.recognizer(&asset.file)?;
        recognizer.transcribe(&pcm, options)
    }

    fn recognizer(&self, model: &str) -> Result<Arc<dyn Recognizer>, Error> {
        let mut loaded = self.loaded.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((name, recognizer)) = loaded.as_ref()
            && name == model
        {
            return Ok(Arc::clone(recognizer));
        }
        // Release the previous model before loading the next one.
        *loaded = None;
        let recognizer: Arc<dyn Recognizer> = self.manager.load(model, self.threads)?.into();
        *loaded = Some((model.to_string(), Arc::clone(&recognizer)));
        Ok(recognizer)
    }
}

impl Driver for LocalDriver {
    fn transcribe<'a>(
        &'a self,
        path: &'a Path,
        options: &'a Options,
    ) -> BoxFuture<'a, laravel::Result<Transcript>> {
        Box::pin(async move {
            let permit = Arc::clone(&self.jobs).acquire_owned().await?;
            let shared = Arc::clone(&self.shared);
            let (path, options) = (path.to_path_buf(), options.clone());
            // The permit moves into the job: if the request is dropped, the
            // job still counts until the engine finishes.
            let result = task::spawn_blocking(move || {
                let _permit = permit;
                shared.transcribe(&path, &options)
            })
            .await?;
            result.map_err(|error| match error {
                Error::Audio(_) | Error::Language(_) => abort_with(422, error.to_string()),
                Error::Limit(_) => abort_with(413, error.to_string()),
                Error::Model(_) => error.into(),
            })
        })
    }
}
