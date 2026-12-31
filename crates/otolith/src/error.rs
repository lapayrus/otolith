use std::fmt;

/// Errors returned by the public API.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// A model file could not be loaded or a model operation failed.
    Model(String),
    /// The language could not be resolved or is not supported by the model.
    Language(String),
    /// Audio is longer than the requested duration limit.
    Limit(String),
    /// An audio file could not be opened or decoded.
    Audio(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Model(message) => write!(f, "model error: {message}"),
            Error::Language(message) => write!(f, "language error: {message}"),
            Error::Limit(message) => write!(f, "limit error: {message}"),
            Error::Audio(message) => write!(f, "audio error: {message}"),
        }
    }
}

impl std::error::Error for Error {}
