use std::path::Path;

use futures_util::future::BoxFuture;
use laravel::ai::{self, Attachment};
use laravel::time::ToSpan;
use otolith::{Options, Transcript};

use crate::Driver;

/// Sends audio to an online provider through Laravel's AI SDK.
///
/// Keys, base URLs and default models come from the AI SDK's own settings. The
/// SDK returns text without word timestamps, so [`Transcript::words`] and
/// subtitles are empty. Vocabulary and beam width do not apply.
pub struct AiDriver {
    provider: String,
}

impl AiDriver {
    /// Use the AI SDK provider named `provider`, such as `openai`.
    pub fn new(provider: impl Into<String>) -> Self {
        Self {
            provider: provider.into(),
        }
    }
}

impl Driver for AiDriver {
    fn transcribe<'a>(
        &'a self,
        path: &'a Path,
        options: &'a Options,
    ) -> BoxFuture<'a, laravel::Result<Transcript>> {
        Box::pin(async move {
            let mut pending = ai::transcribe(Attachment::from_path(path))
                .provider(self.provider.as_str())
                .timeout(120.seconds());
            if let Some(language) = &options.language {
                pending = pending.language(language);
            }
            let response = pending.await?;
            let transcript = Transcript::from_text(response.text);
            Ok(match &options.language {
                Some(language) => transcript.with_language(language),
                None => transcript,
            })
        })
    }
}
