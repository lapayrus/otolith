use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use flate2::read::GzDecoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::engine::{Engine, EnginePaths, Recognizer};
use crate::error::Error;

const MANIFEST: &str = include_str!("../../../models.json");
/// Engine of catalog assets that do not name one.
const DEFAULT_ENGINE: &str = "tinyasr";
const VAD_FILE: &str = "silero_vad.onnx";
const LID_FILE: &str = "tinylid.bin";
const PARAGRAPHS_FILE: &str = "tinypar.tpar";

#[derive(Clone, Debug, Deserialize)]
struct RawManifest {
    source: String,
    revision: String,
    assets: BTreeMap<String, RawAsset>,
    language_models: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Deserialize)]
struct RawAsset {
    file: String,
    gzip: String,
    compressed_size: u64,
    sha256: String,
    #[serde(default)]
    languages: Vec<String>,
    #[serde(default = "default_engine")]
    engine: String,
}

fn default_engine() -> String {
    DEFAULT_ENGINE.to_string()
}

/// One pinned model archive from `models.json`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelAsset {
    /// Uncompressed file name in the cache, for example `en-ru-uk.tzf`.
    pub file: String,
    /// Compressed archive name, for example `en-ru-uk.tzf.gz`.
    pub gzip: String,
    /// Exact compressed archive size in bytes.
    pub compressed_size: u64,
    /// Lowercase hex SHA-256 of the compressed archive.
    pub sha256: String,
    /// Language codes covered by this recognizer model.
    pub languages: Vec<String>,
    /// Engine that runs this model; `tinyasr` unless `models.json` names one.
    pub engine: String,
}

impl ModelAsset {
    /// Whether this asset's language list covers `language`, comparing
    /// normalized codes.
    pub fn supports_language(&self, language: &str) -> bool {
        let normalized = normalize_language(language);
        self.languages
            .iter()
            .any(|supported| normalize_language(supported) == normalized)
    }
}

/// The pinned model catalog parsed from root `models.json`.
#[derive(Clone, Debug)]
pub struct ModelCatalog {
    source: String,
    revision: String,
    assets: BTreeMap<String, ModelAsset>,
    language_names: Vec<String>,
    languages: BTreeMap<String, String>,
}

impl ModelCatalog {
    /// Parse the repository's root `models.json` bundled into the crate.
    pub fn builtin() -> Result<Self, Error> {
        Self::from_json(MANIFEST)
    }

    /// Parse a `models.json` manifest.
    pub fn from_json(json: &str) -> Result<Self, Error> {
        let raw: RawManifest = serde_json::from_str(json)
            .map_err(|error| Error::Model(format!("models.json: {error}")))?;
        if !valid_base_url(&raw.source) {
            return Err(Error::Model(
                "models.json: invalid source URL (expected http(s) without credentials, query or fragment)"
                    .to_string(),
            ));
        }
        if !valid_segment(&raw.revision) {
            return Err(Error::Model(format!(
                "models.json: invalid revision {:?}",
                raw.revision
            )));
        }
        if raw.assets.is_empty() {
            return Err(Error::Model("models.json: no assets".to_string()));
        }

        let mut assets = BTreeMap::new();
        let mut files = BTreeMap::new();
        for (key, raw_asset) in raw.assets {
            if !valid_segment(&key) || raw_asset.gzip != key {
                return Err(Error::Model(format!(
                    "models.json: invalid asset name {key:?}"
                )));
            }
            if !valid_segment(&raw_asset.file) {
                return Err(Error::Model(format!(
                    "models.json: invalid file name {:?} for {key:?}",
                    raw_asset.file
                )));
            }
            if raw_asset.compressed_size == 0 {
                return Err(Error::Model(format!(
                    "models.json: zero compressed_size for {key:?}"
                )));
            }
            if raw_asset.sha256.len() != 64
                || !raw_asset
                    .sha256
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit())
            {
                return Err(Error::Model(format!(
                    "models.json: invalid SHA-256 for {key:?}"
                )));
            }
            if files.insert(raw_asset.file.clone(), key.clone()).is_some() {
                return Err(Error::Model(format!(
                    "models.json: duplicate file name {:?}",
                    raw_asset.file
                )));
            }
            assets.insert(
                key,
                ModelAsset {
                    file: raw_asset.file,
                    gzip: raw_asset.gzip,
                    compressed_size: raw_asset.compressed_size,
                    sha256: raw_asset.sha256.to_ascii_lowercase(),
                    languages: raw_asset.languages,
                    engine: raw_asset.engine,
                },
            );
        }

        for asset in assets.values() {
            if assets.contains_key(&asset.file) {
                return Err(Error::Model(format!(
                    "models.json: file name {:?} collides with an archive name",
                    asset.file
                )));
            }
        }

        let mut language_names = Vec::with_capacity(raw.language_models.len());
        let mut languages = BTreeMap::new();
        for (language, file) in raw.language_models {
            if language.trim().is_empty() {
                return Err(Error::Model("models.json: empty language code".to_string()));
            }
            let key = files.get(&file).ok_or_else(|| {
                Error::Model(format!(
                    "models.json: language {language:?} references unknown file {file:?}"
                ))
            })?;
            let normalized = normalize_language(&language);
            if languages.insert(normalized.clone(), key.clone()).is_some() {
                return Err(Error::Model(format!(
                    "models.json: duplicate language code {language:?}"
                )));
            }
            language_names.push(language);
        }

        Ok(Self {
            source: raw.source,
            revision: raw.revision,
            assets,
            language_names,
            languages,
        })
    }

    /// Base URL of the pinned model source (Hugging Face by default).
    pub fn source(&self) -> &str {
        &self.source
    }

    /// Pinned upstream revision used in download URLs.
    pub fn revision(&self) -> &str {
        &self.revision
    }

    /// All pinned assets, keyed by their compressed archive name.
    pub fn assets(&self) -> &BTreeMap<String, ModelAsset> {
        &self.assets
    }

    /// All language codes from `models.json`.
    pub fn languages(&self) -> impl Iterator<Item = &str> {
        self.language_names.iter().map(String::as_str)
    }

    /// Find an asset by compressed archive name (`en-ru-uk.tzf.gz`) or
    /// uncompressed file name (`en-ru-uk.tzf`).
    pub fn asset(&self, name: &str) -> Result<&ModelAsset, Error> {
        if let Some(asset) = self.assets.get(name) {
            return Ok(asset);
        }
        self.assets
            .values()
            .find(|asset| asset.file == name)
            .ok_or_else(|| Error::Model(format!("unknown model asset {name:?} in models.json")))
    }

    /// Resolve a language code to its recognizer model.
    pub fn asset_for_language(&self, language: &str) -> Result<&ModelAsset, Error> {
        let normalized = normalize_language(language);
        let key = self.languages.get(&normalized).ok_or_else(|| {
            Error::Language(format!(
                "language {language:?} is not supported by models.json"
            ))
        })?;
        self.assets
            .get(key)
            .ok_or_else(|| Error::Model(format!("models.json: missing asset {key:?}")))
    }
}

/// Where [`ModelManager`] gets pinned model archives from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ModelSource {
    /// The source URL and pinned revision in `models.json`.
    Pinned,
    /// A self-hosted HTTP(S) mirror with the same
    /// `resolve/<revision>/models/<gzip>` path layout as the upstream source.
    Mirror(String),
    /// A self-hosted directory containing the pinned `.gz` archives.
    Directory(PathBuf),
}

/// Downloads pinned models into a cache once, verifies them and returns local
/// paths for [`crate::Engine`].
///
/// Downloads are direct HTTP(S) requests to `models.json`'s pinned revision or
/// to a configured self-hosted source. Nothing is sent to analytics or
/// telemetry services.
#[derive(Clone, Debug)]
pub struct ModelManager {
    catalog: ModelCatalog,
    cache_dir: PathBuf,
    source: ModelSource,
}

impl ModelManager {
    /// Create a manager using the bundled `models.json` and the default pinned
    /// Hugging Face source.
    pub fn new(cache_dir: impl Into<PathBuf>) -> Result<Self, Error> {
        Ok(Self::with_catalog(cache_dir, ModelCatalog::builtin()?))
    }

    /// Create a manager using a custom catalog and the catalog's pinned source.
    pub fn with_catalog(cache_dir: impl Into<PathBuf>, catalog: ModelCatalog) -> Self {
        Self {
            catalog,
            cache_dir: cache_dir.into(),
            source: ModelSource::Pinned,
        }
    }

    /// Override where model archives are read from. Hashes and sizes from the
    /// catalog are still checked, so tampered files are refused.
    pub fn with_source(mut self, source: ModelSource) -> Result<Self, Error> {
        match &source {
            ModelSource::Pinned => {}
            ModelSource::Mirror(url) => {
                if !valid_base_url(url) {
                    return Err(Error::Model(
                        "invalid model mirror URL (expected http(s) without credentials, query or fragment)"
                            .to_string(),
                    ));
                }
            }
            ModelSource::Directory(dir) => {
                if dir.as_os_str().is_empty() {
                    return Err(Error::Model("empty model source directory".to_string()));
                }
            }
        }
        self.source = source;
        Ok(self)
    }

    /// The catalog used by this manager.
    pub fn catalog(&self) -> &ModelCatalog {
        &self.catalog
    }

    /// The cache directory used by this manager.
    pub fn cache_dir(&self) -> &Path {
        &self.cache_dir
    }

    /// Ensure the recognizer model for `language` is cached and verified, then
    /// return the path to the uncompressed `.tzf` file.
    pub fn ensure_language(&self, language: &str) -> Result<PathBuf, Error> {
        let asset = self.catalog.asset_for_language(language)?;
        self.ensure(asset)
    }

    /// Ensure an asset (by archive or file name) is cached and verified, then
    /// return the path to its uncompressed file.
    pub fn ensure_asset(&self, name: &str) -> Result<PathBuf, Error> {
        let asset = self.catalog.asset(name)?;
        self.ensure(asset)
    }

    /// Ensure the recognizer for `language` plus the shared VAD, language
    /// detection and paragraph models are cached and verified.
    pub fn engine_paths(&self, language: &str) -> Result<EnginePaths, Error> {
        let asr = self.ensure_language(language)?;
        self.shared_engine_paths(asr)
    }

    /// Ensure an asset (by archive or file name) plus the shared VAD, language
    /// detection and paragraph models are cached and verified.
    pub fn engine_paths_for_asset(&self, name: &str) -> Result<EnginePaths, Error> {
        let asr = self.ensure_asset(name)?;
        self.shared_engine_paths(asr)
    }

    /// Download and load a recognizer model (by archive or file name) with the
    /// engine named in the catalog. New offline engines are added here.
    pub fn load(&self, name: &str, threads: Option<usize>) -> Result<Box<dyn Recognizer>, Error> {
        let asset = self.catalog.asset(name)?;
        match asset.engine.as_str() {
            DEFAULT_ENGINE => {
                let mut engine = Engine::from_files(self.engine_paths_for_asset(name)?)?;
                if let Some(threads) = threads {
                    engine.set_threads(threads);
                }
                Ok(Box::new(engine))
            }
            engine => Err(Error::Model(format!(
                "model {name:?} needs engine {engine:?}, which this build does not include"
            ))),
        }
    }

    fn shared_engine_paths(&self, asr: PathBuf) -> Result<EnginePaths, Error> {
        let vad = self.ensure_asset(VAD_FILE)?;
        let language = self.ensure_asset(LID_FILE)?;
        let paragraphs = self.ensure_asset(PARAGRAPHS_FILE)?;
        Ok(EnginePaths {
            asr,
            vad,
            language: Some(language),
            paragraphs: Some(paragraphs),
        })
    }

    fn ensure(&self, asset: &ModelAsset) -> Result<PathBuf, Error> {
        if self.cache_dir.as_os_str().is_empty() {
            return Err(Error::Model("cache directory is empty".to_string()));
        }
        fs::create_dir_all(&self.cache_dir).map_err(|error| {
            Error::Model(format!(
                "cache directory {}: {error}",
                self.cache_dir.display()
            ))
        })?;
        let lock_path = self.cache_dir.join(format!(".{}.lock", asset.gzip));
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|error| Error::Model(format!("open lock {}: {error}", lock_path.display())))?;
        lock.lock()
            .map_err(|error| Error::Model(format!("lock {}: {error}", lock_path.display())))?;
        let result = self.ensure_locked(asset);
        let _ = lock.unlock();
        result
    }

    fn ensure_locked(&self, asset: &ModelAsset) -> Result<PathBuf, Error> {
        let packed = self.cache_dir.join(&asset.gzip);
        let unpacked = self.cache_dir.join(&asset.file);
        if packed.exists() {
            verify_packed(&packed, asset)?;
        } else {
            self.fetch_into_cache(asset, &packed)?;
        }
        if unpacked.exists() {
            verify_unpacked(&packed, &unpacked, asset)?;
        } else {
            extract(&packed, &unpacked, asset, &self.cache_dir)?;
        }
        Ok(unpacked)
    }

    fn fetch_into_cache(&self, asset: &ModelAsset, packed: &Path) -> Result<(), Error> {
        let mut temp = TempFile::create(&self.cache_dir, &asset.gzip)?;
        match &self.source {
            ModelSource::Directory(dir) => {
                let source_path = dir.join(&asset.gzip);
                let display = source_path.display().to_string();
                let mut file = File::open(&source_path)
                    .map_err(|error| Error::Model(format!("model source {display}: {error}")))?;
                copy_verified(&mut file, &mut temp, asset, &display)?;
            }
            ModelSource::Pinned | ModelSource::Mirror(_) => {
                let base = match &self.source {
                    ModelSource::Pinned => self.catalog.source.as_str(),
                    ModelSource::Mirror(url) => url.as_str(),
                    ModelSource::Directory(_) => unreachable!(),
                };
                let url = format!(
                    "{}/resolve/{}/models/{}",
                    base.trim_end_matches('/'),
                    self.catalog.revision,
                    asset.gzip
                );
                let agent: ureq::Agent = ureq::Agent::config_builder()
                    .user_agent(concat!("otolith/", env!("CARGO_PKG_VERSION")))
                    .timeout_connect(Some(Duration::from_secs(30)))
                    .timeout_per_read(Some(Duration::from_secs(60)))
                    .max_redirects(5)
                    .build()
                    .into();
                let mut response = agent
                    .get(&url)
                    .call()
                    .map_err(|error| Error::Model(format!("download {url}: {error}")))?;
                if let Some(length) = response.body().content_length()
                    && length != asset.compressed_size
                {
                    return Err(Error::Model(format!(
                        "download {url}: size {length} does not match pinned {}; refusing tampered model",
                        asset.compressed_size
                    )));
                }
                let mut body = response.body_mut().as_reader();
                copy_verified(&mut body, &mut temp, asset, &url)?;
            }
        }
        temp.persist(packed)
    }
}

fn normalize_language(language: &str) -> String {
    language.trim().replace('_', "-").to_lowercase()
}

fn valid_base_url(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once("://") else {
        return false;
    };
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https")
        || rest.is_empty()
        || url
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || matches!(ch, '?' | '#'))
    {
        return false;
    }
    let authority = rest.split('/').next().unwrap_or("");
    !authority.is_empty() && !authority.contains('@')
}

fn valid_segment(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && !value.chars().any(|ch| {
            ch.is_whitespace()
                || ch.is_control()
                || matches!(
                    ch,
                    '/' | '\\' | '?' | '#' | ':' | '*' | '"' | '<' | '>' | '|'
                )
        })
}

fn verify_packed(path: &Path, asset: &ModelAsset) -> Result<(), Error> {
    let metadata = fs::metadata(path)
        .map_err(|error| Error::Model(format!("cached model {}: {error}", path.display())))?;
    if !metadata.is_file() {
        return Err(Error::Model(format!(
            "cached model {} is not a file; refusing tampered model",
            path.display()
        )));
    }
    if metadata.len() != asset.compressed_size {
        return Err(Error::Model(format!(
            "cached model {}: size {} does not match pinned {}; refusing tampered or corrupt model",
            path.display(),
            metadata.len(),
            asset.compressed_size
        )));
    }
    let actual = hash_file(path)?;
    if actual != asset.sha256 {
        return Err(Error::Model(format!(
            "cached model {}: SHA-256 {actual} does not match pinned {}; refusing tampered or corrupt model",
            path.display(),
            asset.sha256
        )));
    }
    Ok(())
}

fn hash_file(path: &Path) -> Result<String, Error> {
    let file = File::open(path)
        .map_err(|error| Error::Model(format!("open model {}: {error}", path.display())))?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => {
                return Err(Error::Model(format!(
                    "read model {}: {error}",
                    path.display()
                )));
            }
        };
        hasher.update(&buffer[..read]);
    }
    Ok(hex_digest(hasher))
}

fn hex_digest(hasher: Sha256) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = hasher.finalize();
    let bytes: &[u8] = digest.as_ref();
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn verify_unpacked(packed: &Path, unpacked: &Path, asset: &ModelAsset) -> Result<(), Error> {
    let metadata = fs::metadata(unpacked)
        .map_err(|error| Error::Model(format!("cached model {}: {error}", unpacked.display())))?;
    if !metadata.is_file() {
        return Err(Error::Model(format!(
            "cached model {} is not a file; refusing tampered model",
            unpacked.display()
        )));
    }
    let packed_file = File::open(packed)
        .map_err(|error| Error::Model(format!("open model {}: {error}", packed.display())))?;
    let unpacked_file = File::open(unpacked).map_err(|error| {
        Error::Model(format!("open cached model {}: {error}", unpacked.display()))
    })?;
    let mut decoder = GzDecoder::new(BufReader::new(packed_file));
    let mut current = BufReader::new(unpacked_file);
    let mut expected = [0u8; 64 * 1024];
    let mut actual = [0u8; 64 * 1024];
    loop {
        let expected_len = read_chunk(&mut decoder, &mut expected).map_err(|error| {
            Error::Model(format!(
                "unpack {} for {}: {error}",
                asset.gzip,
                unpacked.display()
            ))
        })?;
        let actual_len = read_chunk(&mut current, &mut actual).map_err(|error| {
            Error::Model(format!("read cached model {}: {error}", unpacked.display()))
        })?;
        if expected_len != actual_len || expected[..expected_len] != actual[..actual_len] {
            return Err(Error::Model(format!(
                "cached model {} does not match pinned archive {}; refusing tampered or corrupt model",
                unpacked.display(),
                asset.gzip
            )));
        }
        if expected_len == 0 {
            break;
        }
    }
    Ok(())
}

fn extract(
    packed: &Path,
    unpacked: &Path,
    asset: &ModelAsset,
    cache_dir: &Path,
) -> Result<(), Error> {
    let packed_file = File::open(packed)
        .map_err(|error| Error::Model(format!("open model {}: {error}", packed.display())))?;
    let mut decoder = GzDecoder::new(BufReader::new(packed_file));
    let mut temp = TempFile::create(cache_dir, &format!("{}.extract", asset.file))?;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = match decoder.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => {
                return Err(Error::Model(format!(
                    "unpack {} for {}: {error}",
                    asset.gzip,
                    unpacked.display()
                )));
            }
        };
        temp.file().write_all(&buffer[..read]).map_err(|error| {
            Error::Model(format!(
                "write temporary model for {}: {error}",
                unpacked.display()
            ))
        })?;
    }
    temp.persist(unpacked)
}

fn copy_verified<R: Read>(
    reader: &mut R,
    temp: &mut TempFile,
    asset: &ModelAsset,
    source: &str,
) -> Result<(), Error> {
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => {
                return Err(Error::Model(format!(
                    "read {} from {source}: {error}",
                    asset.gzip
                )));
            }
        };
        total = total.checked_add(read as u64).ok_or_else(|| {
            Error::Model(format!(
                "model {} from {source}: size overflow; refusing tampered model",
                asset.gzip
            ))
        })?;
        if total > asset.compressed_size {
            return Err(Error::Model(format!(
                "model {} from {source}: size exceeds pinned {} bytes; refusing tampered model",
                asset.gzip, asset.compressed_size
            )));
        }
        hasher.update(&buffer[..read]);
        temp.file()
            .write_all(&buffer[..read])
            .map_err(|error| Error::Model(format!("write temporary model: {error}")))?;
    }
    if total != asset.compressed_size {
        return Err(Error::Model(format!(
            "model {} from {source}: size {total} does not match pinned {}; refusing tampered model",
            asset.gzip, asset.compressed_size
        )));
    }
    let actual = hex_digest(hasher);
    if actual != asset.sha256 {
        return Err(Error::Model(format!(
            "model {} from {source}: SHA-256 {actual} does not match pinned {}; refusing tampered model",
            asset.gzip, asset.sha256
        )));
    }
    Ok(())
}

fn read_chunk(reader: &mut impl Read, buffer: &mut [u8]) -> io::Result<usize> {
    let mut total = 0;
    while total < buffer.len() {
        match reader.read(&mut buffer[total..]) {
            Ok(0) => break,
            Ok(read) => total += read,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(total)
}

struct TempFile {
    path: Option<PathBuf>,
    file: Option<File>,
}

impl TempFile {
    fn create(dir: &Path, label: &str) -> Result<Self, Error> {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        loop {
            let name = format!(
                ".{label}.{}.{}.tmp",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::Relaxed)
            );
            let path = dir.join(name);
            let mut options = OpenOptions::new();
            options.read(true).write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            match options.open(&path) {
                Ok(file) => {
                    return Ok(Self {
                        path: Some(path),
                        file: Some(file),
                    });
                }
                Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(Error::Model(format!(
                        "create temporary file in {}: {error}",
                        dir.display()
                    )));
                }
            }
        }
    }

    fn file(&mut self) -> &mut File {
        self.file.as_mut().expect("temporary file is open")
    }

    fn persist(mut self, destination: &Path) -> Result<(), Error> {
        if let Some(file) = self.file.take() {
            file.sync_all().map_err(|error| {
                Error::Model(format!(
                    "sync temporary model for {}: {error}",
                    destination.display()
                ))
            })?;
        }
        let path = self.path.as_ref().expect("temporary path exists");
        fs::rename(path, destination).map_err(|error| {
            Error::Model(format!("install model {}: {error}", destination.display()))
        })?;
        self.path = None;
        Ok(())
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = self.file.take();
            let _ = fs::remove_file(path);
        }
    }
}
