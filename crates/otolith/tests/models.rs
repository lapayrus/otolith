use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use flate2::Compression;
use flate2::write::GzEncoder;
use otolith::{Error, ModelCatalog, ModelManager, ModelSource};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

struct TestDir(PathBuf);

impl TestDir {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "otolith-models-test-{}-{}-{label}",
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Fixture {
    file: String,
    gzip: String,
    content: Vec<u8>,
    compressed: Vec<u8>,
}

impl Fixture {
    fn new(file: &str, content: &[u8]) -> Self {
        let gzip = format!("{file}.gz");
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(content).unwrap();
        let compressed = encoder.finish().unwrap();
        Self {
            file: file.to_string(),
            gzip,
            content: content.to_vec(),
            compressed,
        }
    }
}

fn model_bytes() -> Vec<u8> {
    (0u32..150_000)
        .map(|index| (index.wrapping_mul(2_654_435_761) >> 24) as u8)
        .collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn manifest(
    source: &str,
    revision: &str,
    assets: &[(&Fixture, &[&str])],
    language_models: &[(&str, &str)],
) -> String {
    let mut asset_map = serde_json::Map::new();
    for (fixture, languages) in assets {
        asset_map.insert(
            fixture.gzip.clone(),
            json!({
                "file": fixture.file,
                "gzip": fixture.gzip,
                "compressed_size": fixture.compressed.len(),
                "sha256": sha256_hex(&fixture.compressed),
                "languages": languages,
            }),
        );
    }
    let mut languages = serde_json::Map::new();
    for (language, file) in language_models {
        languages.insert((*language).to_string(), json!(file));
    }
    json!({
        "source": source,
        "revision": revision,
        "assets": Value::Object(asset_map),
        "language_models": Value::Object(languages),
    })
    .to_string()
}

fn make_catalog(
    source: &str,
    revision: &str,
    assets: &[(&Fixture, &[&str])],
    language_models: &[(&str, &str)],
) -> ModelCatalog {
    ModelCatalog::from_json(&manifest(source, revision, assets, language_models)).unwrap()
}

#[derive(Clone)]
struct Response {
    status: &'static str,
    body: Vec<u8>,
    content_length: bool,
}

impl Response {
    fn ok(body: Vec<u8>) -> Self {
        Self {
            status: "200 OK",
            body,
            content_length: true,
        }
    }

    fn close_delimited(body: Vec<u8>) -> Self {
        Self {
            status: "200 OK",
            body,
            content_length: false,
        }
    }

    fn not_found() -> Self {
        Self {
            status: "404 Not Found",
            body: b"missing".to_vec(),
            content_length: true,
        }
    }
}

#[derive(Clone, Debug)]
struct SeenRequest {
    path: String,
    headers: String,
}

struct TestServer {
    base: String,
    seen: Arc<Mutex<Vec<SeenRequest>>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl TestServer {
    fn start(routes: HashMap<String, Response>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let routes = Arc::new(routes);
        let seen_thread = Arc::clone(&seen);
        let stop_thread = Arc::clone(&stop);
        let handle = thread::spawn(move || {
            while !stop_thread.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        // On Windows (and macOS) an accepted socket can inherit the listener's
                        // nonblocking mode; clear it before reading or writing the response.
                        stream.set_nonblocking(false).unwrap();
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
                        let (request_line, headers) = read_request(&mut stream);
                        let path = request_line
                            .split_whitespace()
                            .nth(1)
                            .unwrap_or("")
                            .to_string();
                        seen_thread.lock().unwrap().push(SeenRequest {
                            path: path.clone(),
                            headers,
                        });
                        let response = routes
                            .get(&path)
                            .cloned()
                            .unwrap_or_else(Response::not_found);
                        let version = if response.content_length {
                            "HTTP/1.1"
                        } else {
                            "HTTP/1.0"
                        };
                        let head = if response.content_length {
                            format!(
                                "{version} {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                response.status,
                                response.body.len()
                            )
                        } else {
                            format!("{version} {}\r\nConnection: close\r\n\r\n", response.status)
                        };
                        let _ = stream.write_all(head.as_bytes());
                        let _ = stream.write_all(&response.body);
                        let _ = stream.flush();
                        // Send FIN after the body is queued, then wait for the client to close so
                        // Windows cannot reset the connection while the response is still in flight.
                        let _ = stream.shutdown(std::net::Shutdown::Write);
                        let mut drain = [0u8; 1024];
                        while let Ok(read) = stream.read(&mut drain) {
                            if read == 0 {
                                break;
                            }
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            base: format!("http://{addr}"),
            seen,
            stop,
            handle: Some(handle),
        }
    }

    fn requests(&self) -> Vec<SeenRequest> {
        self.seen.lock().unwrap().clone()
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

fn read_request(stream: &mut TcpStream) -> (String, String) {
    let mut data = Vec::new();
    let mut buffer = [0u8; 1024];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                data.extend_from_slice(&buffer[..read]);
                if data.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&data);
    let (head, _) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("").to_string();
    let headers = lines.collect::<Vec<_>>().join("\n").to_ascii_lowercase();
    (request_line, headers)
}

fn non_hidden_entries(dir: &Path) -> Vec<String> {
    if !dir.exists() {
        return Vec::new();
    }
    let mut entries: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| !name.ends_with(".lock"))
        .collect();
    entries.sort();
    entries
}

#[test]
fn builtin_catalog_maps_languages_and_pinned_metadata() {
    let catalog = ModelCatalog::builtin().unwrap();
    assert_eq!(
        catalog.source(),
        "https://huggingface.co/TelegramMessenger/TinyASR"
    );
    assert_eq!(
        catalog.revision(),
        "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239"
    );

    let en = catalog.asset_for_language("en").unwrap();
    assert_eq!(en.file, "en-ru-uk.tzf");
    assert_eq!(en.gzip, "en-ru-uk.tzf.gz");
    assert_eq!(en.compressed_size, 33_400_935);
    assert_eq!(
        en.sha256,
        "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53"
    );
    assert_eq!(catalog.asset_for_language("ru").unwrap(), en);
    assert_eq!(
        catalog.asset_for_language("zh-Hans").unwrap().file,
        "zh.tzf"
    );
    let en_fa = catalog.asset("en-fa.tzf").unwrap();
    assert!(en_fa.supports_language("en"));
    assert!(en_fa.supports_language("FA"));
    assert!(!en_fa.supports_language("ru"));
    assert_eq!(
        catalog.asset_for_language("zh_hans").unwrap().file,
        "zh.tzf"
    );
    assert_eq!(
        catalog.asset_for_language("sr_latn").unwrap().gzip,
        "bg-sr-hr-bs-sl-mk.tzf.gz"
    );
    assert_eq!(
        catalog.asset_for_language("no-Bokmål").unwrap().gzip,
        "nl-sv-no-da-is-af.tzf.gz"
    );
    assert!(matches!(
        catalog.asset_for_language("xx"),
        Err(Error::Language(_))
    ));

    assert_eq!(
        catalog.asset("silero_vad.onnx").unwrap().gzip,
        "silero_vad.onnx.gz"
    );
    assert_eq!(
        catalog.asset("silero_vad.onnx.gz").unwrap().file,
        "silero_vad.onnx"
    );
    assert!(matches!(catalog.asset("missing.bin"), Err(Error::Model(_))));

    let languages: Vec<String> = catalog.languages().map(str::to_owned).collect();
    assert!(languages.len() > 80);
    for language in &languages {
        assert!(
            catalog.asset_for_language(language).is_ok(),
            "{language} has no model"
        );
    }
}

#[test]
fn downloads_verified_models_once_and_reuses_cache() {
    let dir = TestDir::new("download-once");
    let cache = dir.path().join("cache");
    let fixture = Fixture::new("en-test.tzf", &model_bytes());
    let revision = "rev-123";
    let server = TestServer::start(HashMap::from([(
        format!("/resolve/{revision}/models/{}", fixture.gzip),
        Response::ok(fixture.compressed.clone()),
    )]));
    let catalog = make_catalog(
        &server.base,
        revision,
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(&cache, catalog);

    let path = manager.ensure_language("en").unwrap();
    assert_eq!(path, cache.join("en-test.tzf"));
    assert_eq!(fs::read(&path).unwrap(), fixture.content);
    assert_eq!(
        fs::read(cache.join(&fixture.gzip)).unwrap(),
        fixture.compressed
    );
    assert!(matches!(
        manager.ensure_language("EN").unwrap(),
        ref same if same == &path
    ));

    let requests = server.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].path,
        format!("/resolve/{revision}/models/{}", fixture.gzip)
    );
    assert!(!requests[0].path.contains('?'));
    let user_agent = format!("user-agent: otolith/{}", env!("CARGO_PKG_VERSION"));
    assert!(
        requests[0].headers.contains(&user_agent),
        "{}",
        requests[0].headers
    );
    assert!(!requests[0].headers.contains("cookie"));

    drop(server);
    assert_eq!(manager.ensure_language("en").unwrap(), path);
    assert_eq!(manager.ensure_asset("en-test.tzf").unwrap(), path);
}

#[test]
#[cfg(unix)]
fn cached_files_are_private_on_unix() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TestDir::new("permissions");
    let source = dir.path().join("source");
    fs::create_dir_all(&source).unwrap();
    let fixture = Fixture::new("en-test.tzf", b"model bytes");
    fs::write(source.join(&fixture.gzip), &fixture.compressed).unwrap();
    let catalog = make_catalog(
        "http://unused.invalid",
        "rev-permissions",
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(dir.path().join("cache"), catalog)
        .with_source(ModelSource::Directory(source))
        .unwrap();
    let unpacked = manager.ensure_language("en").unwrap();
    for path in [unpacked, manager.cache_dir().join(&fixture.gzip)] {
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "{} has mode {:o}", path.display(), mode);
    }
}

#[test]
fn concurrent_ensures_download_once() {
    let dir = TestDir::new("concurrent");
    let cache = dir.path().join("cache");
    let fixture = Fixture::new("en-test.tzf", &model_bytes());
    let revision = "rev-concurrent";
    let server = TestServer::start(HashMap::from([(
        format!("/resolve/{revision}/models/{}", fixture.gzip),
        Response::ok(fixture.compressed.clone()),
    )]));
    let catalog = make_catalog(
        &server.base,
        revision,
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(&cache, catalog);
    let first = manager.clone();
    let second = manager.clone();
    let first = thread::spawn(move || first.ensure_language("en"));
    let second = thread::spawn(move || second.ensure_language("en"));
    let first = first.join().unwrap().unwrap();
    let second = second.join().unwrap().unwrap();
    assert_eq!(first, second);
    assert_eq!(fs::read(first).unwrap(), fixture.content);
    assert_eq!(server.requests().len(), 1);
}

#[test]
fn refuses_tampered_downloads_and_leaves_no_cache_files() {
    let dir = TestDir::new("tampered-download");
    let cache = dir.path().join("cache");
    let fixture = Fixture::new("en-test.tzf", &model_bytes());
    let revision = "rev-tamper";
    let mut tampered = fixture.compressed.clone();
    let index = tampered.len() / 2;
    tampered[index] ^= 0x01;
    let server = TestServer::start(HashMap::from([(
        format!("/resolve/{revision}/models/{}", fixture.gzip),
        Response::ok(tampered),
    )]));
    let catalog = make_catalog(
        &server.base,
        revision,
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(&cache, catalog);

    let error = manager.ensure_language("en").unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(error.to_string().contains("SHA-256"), "{error}");
    assert!(non_hidden_entries(&cache).is_empty());
    assert_eq!(server.requests().len(), 1);
}

#[test]
fn refuses_wrong_size_downloads() {
    let fixture = Fixture::new("en-test.tzf", &model_bytes());
    let revision = "rev-size";
    let cases: [(&str, Vec<u8>, &str); 2] = [
        (
            "short",
            fixture.compressed[..fixture.compressed.len() - 1].to_vec(),
            "does not match pinned",
        ),
        (
            "long",
            {
                let mut bytes = fixture.compressed.clone();
                bytes.push(0);
                bytes
            },
            "exceeds pinned",
        ),
    ];
    for (label, body, expected_message) in cases {
        let dir = TestDir::new(label);
        let cache = dir.path().join("cache");
        let server = TestServer::start(HashMap::from([(
            format!("/resolve/{revision}/models/{}", fixture.gzip),
            Response::close_delimited(body),
        )]));
        let catalog = make_catalog(
            &server.base,
            revision,
            &[(&fixture, &["en"])],
            &[("en", "en-test.tzf")],
        );
        let manager = ModelManager::with_catalog(&cache, catalog);
        let error = manager.ensure_language("en").unwrap_err();
        assert!(matches!(error, Error::Model(_)), "{label}: {error}");
        assert!(
            error.to_string().contains(expected_message),
            "{label}: {error}"
        );
        assert!(non_hidden_entries(&cache).is_empty(), "{label}");
    }
}

#[test]
fn rejects_http_errors() {
    let dir = TestDir::new("http-error");
    let cache = dir.path().join("cache");
    let fixture = Fixture::new("en-test.tzf", &model_bytes());
    let revision = "rev-404";
    let server = TestServer::start(HashMap::new());
    let catalog = make_catalog(
        &server.base,
        revision,
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(&cache, catalog);
    let error = manager.ensure_language("en").unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(error.to_string().contains("404"), "{error}");
    assert!(non_hidden_entries(&cache).is_empty());
}

#[test]
fn refuses_tampered_cached_models() {
    let dir = TestDir::new("tampered-cache");
    let fixture = Fixture::new("en-test.tzf", &model_bytes());
    let revision = "rev-cache";
    let server = TestServer::start(HashMap::from([(
        format!("/resolve/{revision}/models/{}", fixture.gzip),
        Response::ok(fixture.compressed.clone()),
    )]));
    let catalog = make_catalog(
        &server.base,
        revision,
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(dir.path().join("cache"), catalog);
    let unpacked = manager.ensure_language("en").unwrap();
    assert_eq!(server.requests().len(), 1);

    let packed = manager.cache_dir().join(&fixture.gzip);
    let mut tampered = fixture.compressed.clone();
    let index = tampered.len() / 3;
    tampered[index] ^= 0x80;
    fs::write(&packed, &tampered).unwrap();
    let error = manager.ensure_language("en").unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(error.to_string().contains("SHA-256"), "{error}");
    assert_eq!(server.requests().len(), 1);

    fs::write(&packed, &fixture.compressed[..10]).unwrap();
    let error = manager.ensure_language("en").unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(error.to_string().contains("size"), "{error}");
    assert_eq!(server.requests().len(), 1);

    fs::write(&packed, &fixture.compressed).unwrap();
    fs::write(&unpacked, b"tampered model bytes").unwrap();
    let error = manager.ensure_language("en").unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(
        error.to_string().contains("does not match pinned archive"),
        "{error}"
    );
    assert_eq!(server.requests().len(), 1);

    fs::remove_file(&unpacked).unwrap();
    fs::create_dir(&unpacked).unwrap();
    let error = manager.ensure_language("en").unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(error.to_string().contains("is not a file"), "{error}");
    assert_eq!(server.requests().len(), 1);
}

#[test]
fn supports_self_hosted_directory_and_engine_paths() {
    let dir = TestDir::new("self-hosted-dir");
    let source = dir.path().join("source");
    let cache = dir.path().join("cache");
    fs::create_dir_all(&source).unwrap();
    let content = model_bytes();
    let asr = Fixture::new("en-test.tzf", &content);
    let vad = Fixture::new("silero_vad.onnx", b"vad bytes");
    let lid = Fixture::new("tinylid.bin", b"lid bytes");
    let paragraphs = Fixture::new("tinypar.tpar", b"paragraph bytes");
    for fixture in [&asr, &vad, &lid, &paragraphs] {
        fs::write(source.join(&fixture.gzip), &fixture.compressed).unwrap();
    }
    let catalog = make_catalog(
        "http://unused.invalid",
        "rev-self-hosted",
        &[
            (&asr, &["en"]),
            (&vad, &[]),
            (&lid, &[]),
            (&paragraphs, &[]),
        ],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(&cache, catalog)
        .with_source(ModelSource::Directory(source.clone()))
        .unwrap();

    let paths = manager.engine_paths("en").unwrap();
    assert_eq!(paths.asr, cache.join("en-test.tzf"));
    assert_eq!(paths.vad, cache.join("silero_vad.onnx"));
    assert_eq!(paths.language, Some(cache.join("tinylid.bin")));
    assert_eq!(paths.paragraphs, Some(cache.join("tinypar.tpar")));
    assert_eq!(fs::read(&paths.asr).unwrap(), content);
    assert_eq!(fs::read(&paths.vad).unwrap(), b"vad bytes");
    assert_eq!(
        fs::read(paths.language.as_ref().unwrap()).unwrap(),
        b"lid bytes"
    );
    assert_eq!(
        fs::read(paths.paragraphs.as_ref().unwrap()).unwrap(),
        b"paragraph bytes"
    );

    fs::remove_dir_all(&source).unwrap();
    let cached = manager.engine_paths("en").unwrap();
    assert_eq!(cached.asr, paths.asr);
    let by_asset = manager.engine_paths_for_asset("en-test.tzf").unwrap();
    assert_eq!(by_asset.asr, cached.asr);
    assert_eq!(by_asset.vad, cached.vad);
    assert_eq!(by_asset.language, cached.language);
    assert_eq!(by_asset.paragraphs, cached.paragraphs);

    let bad_source = dir.path().join("tampered-source");
    let bad_cache = dir.path().join("bad-cache");
    fs::create_dir_all(&bad_source).unwrap();
    let mut tampered = asr.compressed.clone();
    let index = tampered.len() / 2;
    tampered[index] ^= 0x01;
    fs::write(bad_source.join(&asr.gzip), tampered).unwrap();
    let bad_catalog = make_catalog(
        "http://unused.invalid",
        "rev-self-hosted",
        &[(&asr, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let bad_manager = ModelManager::with_catalog(&bad_cache, bad_catalog)
        .with_source(ModelSource::Directory(bad_source))
        .unwrap();
    let error = bad_manager.ensure_language("en").unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(error.to_string().contains("SHA-256"), "{error}");
    assert!(non_hidden_entries(&bad_cache).is_empty());
}

#[test]
fn supports_self_hosted_http_mirror() {
    let dir = TestDir::new("self-hosted-mirror");
    let cache = dir.path().join("cache");
    let fixture = Fixture::new("en-test.tzf", &model_bytes());
    let revision = "rev-mirror";
    let server = TestServer::start(HashMap::from([(
        format!("/mirror/resolve/{revision}/models/{}", fixture.gzip),
        Response::ok(fixture.compressed.clone()),
    )]));
    let catalog = make_catalog(
        "http://unused.invalid",
        revision,
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(&cache, catalog)
        .with_source(ModelSource::Mirror(format!("{}/mirror/", server.base)))
        .unwrap();
    let path = manager.ensure_language("en").unwrap();
    assert_eq!(fs::read(path).unwrap(), fixture.content);
    let requests = server.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].path,
        format!("/mirror/resolve/{revision}/models/{}", fixture.gzip)
    );

    assert!(matches!(
        manager
            .clone()
            .with_source(ModelSource::Mirror("file:///tmp".to_string())),
        Err(Error::Model(_))
    ));
    assert!(matches!(
        manager
            .clone()
            .with_source(ModelSource::Directory(PathBuf::new())),
        Err(Error::Model(_))
    ));
}

#[test]
fn rejects_credentialed_urls_without_leaking_passwords() {
    let dir = TestDir::new("credentialed-urls");
    let fixture = Fixture::new("en-test.tzf", b"model bytes");
    let catalog = make_catalog(
        "http://unused.invalid",
        "rev",
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let manager = ModelManager::with_catalog(dir.path().join("cache"), catalog);
    let error = manager
        .with_source(ModelSource::Mirror(
            "https://user:secret-password@example.test".to_string(),
        ))
        .unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(!error.to_string().contains("secret-password"), "{error}");
    assert!(!error.to_string().contains("user:"), "{error}");

    let json = manifest(
        "https://user:secret-password@example.test",
        "rev",
        &[(&fixture, &["en"])],
        &[("en", "en-test.tzf")],
    );
    let error = ModelCatalog::from_json(&json).unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(!error.to_string().contains("secret-password"), "{error}");
}

#[test]
fn rejects_empty_cache_directory() {
    let name = format!("otolith-empty-cache-{}.tzf", std::process::id());
    let fixture = Fixture::new(&name, b"model bytes");
    let catalog = make_catalog(
        "http://unused.invalid",
        "rev-empty",
        &[(&fixture, &["en"])],
        &[("en", name.as_str())],
    );
    let manager = ModelManager::with_catalog(PathBuf::new(), catalog);
    let error = manager.ensure_language("en").unwrap_err();
    assert!(matches!(error, Error::Model(_)));
    assert!(
        error.to_string().contains("cache directory is empty"),
        "{error}"
    );
    assert!(!Path::new(&name).exists());
}

#[test]
fn rejects_invalid_model_manifests() {
    let fixture = Fixture::new("ok.tzf", b"model bytes");
    let good = manifest(
        "https://example.test",
        "rev",
        &[(&fixture, &["en"])],
        &[("en", "ok.tzf")],
    );
    let catalog = ModelCatalog::from_json(&good).unwrap();
    assert_eq!(catalog.asset_for_language("en").unwrap().file, "ok.tzf");
    assert_eq!(catalog.source(), "https://example.test");
    assert_eq!(catalog.revision(), "rev");

    let base: Value = serde_json::from_str(&good).unwrap();
    let mut cases = Vec::new();
    let mut bad = base.clone();
    bad["source"] = json!("ftp://example.test");
    cases.push(bad);
    let mut bad = base.clone();
    bad["revision"] = json!("../rev");
    cases.push(bad);
    let mut bad = base.clone();
    bad["assets"]["ok.tzf.gz"]["compressed_size"] = json!(0);
    cases.push(bad);
    let mut bad = base.clone();
    bad["assets"]["ok.tzf.gz"]["sha256"] = json!("deadbeef");
    cases.push(bad);
    let mut bad = base.clone();
    bad["assets"]["ok.tzf.gz"]["file"] = json!("../ok.tzf");
    cases.push(bad);
    let mut bad = base.clone();
    bad["assets"]["ok.tzf.gz"]["file"] = json!("C:ok.tzf");
    cases.push(bad);
    let mut bad = base.clone();
    bad["assets"]["ok.tzf.gz"]["file"] = json!("ok.tzf.gz");
    cases.push(bad);
    let mut bad = base.clone();
    bad["assets"]["ok.tzf.gz"]["gzip"] = json!("other.tzf.gz");
    cases.push(bad);
    let mut bad = base.clone();
    bad["language_models"]["en"] = json!("missing.tzf");
    cases.push(bad);
    let mut bad = base.clone();
    bad["language_models"]["EN"] = json!("ok.tzf");
    cases.push(bad);
    let mut bad = base.clone();
    bad["assets"] = json!({});
    cases.push(bad);
    for bad in cases {
        let error = ModelCatalog::from_json(&bad.to_string()).unwrap_err();
        assert!(matches!(error, Error::Model(_)), "{error}");
    }
    assert!(matches!(
        ModelCatalog::from_json("not json"),
        Err(Error::Model(_))
    ));
}

#[test]
fn assets_name_their_engine_and_unknown_engines_are_refused() {
    let fixture = Fixture::new("ok.tzf", b"model bytes");
    let mut value: Value = serde_json::from_str(&manifest(
        "https://example.test",
        "rev",
        &[(&fixture, &["en"])],
        &[("en", "ok.tzf")],
    ))
    .unwrap();
    let catalog = ModelCatalog::from_json(&value.to_string()).unwrap();
    assert_eq!(catalog.asset("ok.tzf").unwrap().engine, "tinyasr");

    value["assets"]["ok.tzf.gz"]["engine"] = json!("whisper");
    let catalog = ModelCatalog::from_json(&value.to_string()).unwrap();
    let cache = TestDir::new("engine");
    let manager = ModelManager::with_catalog(cache.path(), catalog);
    let error = manager.load("ok.tzf", None).err().expect("unknown engine");
    assert!(
        matches!(&error, Error::Model(message) if message.contains("whisper")),
        "{error}"
    );
    // Refused before anything is downloaded.
    assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 0);
}
