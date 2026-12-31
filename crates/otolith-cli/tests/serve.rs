#![cfg(unix)]

use std::ffi::OsStr;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

fn binary() -> &'static str {
    env!("CARGO_BIN_EXE_otolith")
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let path = std::env::temp_dir().join(format!(
            "otolith-serve-{label}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Server {
    child: Child,
    socket: PathBuf,
}

impl Server {
    fn start<I, S>(socket: &Path, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let child = Command::new(binary())
            .arg("serve")
            .arg("--socket")
            .arg(socket)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        Self {
            child,
            socket: socket.to_path_buf(),
        }
    }

    fn wait_ready(&mut self) {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                let stderr = self.stderr();
                panic!("server exited early with {status}: {stderr}");
            }
            if let Ok(metadata) = fs::symlink_metadata(&self.socket)
                && metadata.file_type().is_socket()
                && metadata.permissions().mode() & 0o777 == 0o600
                && UnixStream::connect(&self.socket).is_ok()
            {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "server did not listen on {}",
                self.socket.display()
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn wait_exit(&mut self) -> ExitStatus {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            if Instant::now() >= deadline {
                let _ = self.child.kill();
                let _ = self.child.wait();
                panic!("server did not exit");
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn stderr(&mut self) -> String {
        let mut stderr = String::new();
        if let Some(pipe) = self.child.stderr.as_mut() {
            let _ = pipe.read_to_string(&mut stderr);
        }
        stderr
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn send_line(socket: &Path, line: &str) -> Value {
    let mut stream = UnixStream::connect(socket).expect("connect to server");
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    stream.write_all(line.as_bytes()).unwrap();
    if !line.ends_with('\n') {
        stream.write_all(b"\n").unwrap();
    }
    stream.flush().unwrap();
    let mut response = String::new();
    BufReader::new(stream).read_line(&mut response).unwrap();
    serde_json::from_str(&response)
        .unwrap_or_else(|error| panic!("invalid response {response:?}: {error}"))
}

fn send(socket: &Path, request: &Value) -> Value {
    send_line(socket, &request.to_string())
}

fn write_silence_wav(path: &Path, seconds: f32) {
    let samples = (seconds * 16_000.0) as u32;
    let data_size = samples * 2;
    let mut wav = Vec::with_capacity(44 + data_size as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_size).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&16_000u32.to_le_bytes());
    wav.extend_from_slice(&(16_000u32 * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    wav.resize(44 + data_size as usize, 0);
    fs::write(path, wav).unwrap();
}

#[test]
fn serves_on_private_socket_and_exits_when_idle() {
    let dir = TempDir::new("idle");
    let socket = dir.path().join("otolith.sock");
    // A socket file left by a dead process is replaced.
    let stale = UnixListener::bind(&socket).unwrap();
    drop(stale);

    let mut server = Server::start(&socket, ["--language", "en", "--idle-timeout", "1"]);
    server.wait_ready();

    let metadata = fs::symlink_metadata(&socket).unwrap();
    assert!(metadata.file_type().is_socket());
    assert_eq!(metadata.permissions().mode() & 0o777, 0o600);
    let lock_metadata = fs::symlink_metadata(dir.path().join(".otolith.sock.lock")).unwrap();
    assert!(lock_metadata.file_type().is_file());
    assert_eq!(lock_metadata.permissions().mode() & 0o777, 0o600);

    let status = server.wait_exit();
    let stderr = server.stderr();
    assert!(status.success(), "exit {status}: {stderr}");
    assert!(!socket.exists());
}

#[test]
fn uses_otolith_socket_env_before_xdg_runtime_dir() {
    let dir = TempDir::new("socket-env");
    let env_socket = dir.path().join("env.sock");
    let runtime = dir.path().join("runtime");
    fs::create_dir(&runtime).unwrap();
    let child = Command::new(binary())
        .args(["serve", "--language", "en", "--idle-timeout", "5"])
        .env("OTOLITH_SOCKET", &env_socket)
        .env("XDG_RUNTIME_DIR", &runtime)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut server = Server {
        child,
        socket: env_socket.clone(),
    };
    server.wait_ready();
    assert!(!runtime.join("otolith.sock").exists());

    let response = send(&env_socket, &json!({"path": "missing.wav"}));
    assert_eq!(response["error"]["kind"], "audio", "{response}");
}

#[test]
fn refuses_symlinked_socket_lock() {
    let dir = TempDir::new("lock-link");
    let socket = dir.path().join("otolith.sock");
    let target = dir.path().join("target");
    fs::write(&target, b"untouched").unwrap();
    let lock = dir.path().join(".otolith.sock.lock");
    std::os::unix::fs::symlink(&target, &lock).unwrap();

    let output = Command::new(binary())
        .arg("serve")
        .arg("--socket")
        .arg(&socket)
        .args(["--language", "en"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(1), "stderr: {stderr}");
    assert!(stderr.contains("socket lock"), "stderr: {stderr}");
    assert!(!socket.exists());
    assert_eq!(fs::read(&target).unwrap(), b"untouched");
}

#[test]
fn tightens_existing_socket_lock_permissions() {
    let dir = TempDir::new("lock-mode");
    let socket = dir.path().join("otolith.sock");
    let lock = dir.path().join(".otolith.sock.lock");
    fs::write(&lock, b"").unwrap();
    fs::set_permissions(&lock, fs::Permissions::from_mode(0o644)).unwrap();
    let mut server = Server::start(&socket, ["--language", "en", "--idle-timeout", "5"]);
    server.wait_ready();

    let metadata = fs::symlink_metadata(&lock).unwrap();
    assert_eq!(metadata.permissions().mode() & 0o777, 0o600);
}

#[test]
fn refuses_non_socket_at_socket_path() {
    let dir = TempDir::new("not-socket");
    let socket = dir.path().join("otolith.sock");
    fs::write(&socket, b"keep me").unwrap();
    let output = Command::new(binary())
        .arg("serve")
        .arg("--socket")
        .arg(&socket)
        .args(["--language", "en"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(1), "stderr: {stderr}");
    assert!(
        stderr.contains("exists and is not a socket"),
        "stderr: {stderr}"
    );
    assert_eq!(fs::read(&socket).unwrap(), b"keep me");
}

#[test]
fn idle_timeout_zero_keeps_server_running() {
    let dir = TempDir::new("idle-zero");
    let socket = dir.path().join("otolith.sock");
    let mut server = Server::start(&socket, ["--language", "en", "--idle-timeout", "0"]);
    server.wait_ready();

    thread::sleep(Duration::from_millis(200));
    assert!(
        server.child.try_wait().unwrap().is_none(),
        "server exited with idle timeout 0"
    );
    let response = send(&socket, &json!({"path": "missing.wav"}));
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["kind"], "audio", "{response}");
}

#[test]
fn rejects_bad_requests_and_enforces_limits() {
    let dir = TempDir::new("limits");
    let socket = dir.path().join("otolith.sock");
    let source = dir.path().join("source");
    fs::create_dir(&source).unwrap();
    let cache = dir.path().join("cache");
    let big_file = dir.path().join("big.bin");
    fs::write(&big_file, vec![0u8; 300_001]).unwrap();
    let long_wav = dir.path().join("long.wav");
    write_silence_wav(&long_wav, 2.5);
    let short_wav = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/audio/sample.wav");

    let mut server = Server::start(
        &socket,
        [
            "--language",
            "en",
            "--model-dir",
            cache.to_str().unwrap(),
            "--source-dir",
            source.to_str().unwrap(),
            "--idle-timeout",
            "10",
            "--max-file-bytes",
            "300000",
            "--max-duration",
            "2",
        ],
    );
    server.wait_ready();

    let invalid_json = send_line(&socket, "{");
    assert_eq!(invalid_json["ok"], false);
    assert_eq!(invalid_json["error"]["kind"], "usage");

    let empty = send_line(&socket, "");
    assert_eq!(empty["error"]["kind"], "usage");

    let oversized = send_line(&socket, &"x".repeat(65_537));
    assert_eq!(oversized["error"]["kind"], "usage");
    assert!(
        oversized["error"]["message"]
            .as_str()
            .unwrap()
            .contains("request exceeds"),
        "{oversized}"
    );

    let missing_path = send(&socket, &json!({}));
    assert_eq!(missing_path["error"]["kind"], "usage");

    let bad_beam = send(&socket, &json!({"path": "missing.wav", "beam": 0}));
    assert_eq!(bad_beam["error"]["kind"], "usage");

    let wide_beam = send(&socket, &json!({"path": "missing.wav", "beam": 33}));
    assert_eq!(wide_beam["error"]["kind"], "usage");

    let wrong_language = send(&socket, &json!({"path": "missing.wav", "language": "ru"}));
    assert_eq!(wrong_language["error"]["kind"], "language");

    let missing_file = send(&socket, &json!({"path": "missing.wav"}));
    assert_eq!(missing_file["error"]["kind"], "audio");

    let directory = send(&socket, &json!({"path": dir.path().to_str().unwrap()}));
    assert_eq!(directory["error"]["kind"], "audio");

    let too_big = send(&socket, &json!({"path": big_file.to_str().unwrap()}));
    assert_eq!(too_big["error"]["kind"], "limit");
    assert!(
        too_big["error"]["message"]
            .as_str()
            .unwrap()
            .contains("limit")
    );

    let too_long = send(&socket, &json!({"path": long_wav.to_str().unwrap()}));
    assert_eq!(too_long["error"]["kind"], "limit");
    assert!(
        too_long["error"]["message"]
            .as_str()
            .unwrap()
            .contains("seconds")
    );

    let no_model = send(&socket, &json!({"path": short_wav.to_str().unwrap()}));
    assert_eq!(no_model["error"]["kind"], "model", "{no_model}");
}

#[test]
fn waits_for_a_free_job_slot() {
    let dir = TempDir::new("slots");
    let socket = dir.path().join("otolith.sock");
    let source = dir.path().join("source");
    fs::create_dir(&source).unwrap();
    let cache = dir.path().join("cache");
    let mut server = Server::start(
        &socket,
        [
            "--language",
            "en",
            "--model-dir",
            cache.to_str().unwrap(),
            "--source-dir",
            source.to_str().unwrap(),
            "--idle-timeout",
            "10",
            "--max-jobs",
            "1",
        ],
    );
    server.wait_ready();

    let first = UnixStream::connect(&socket).unwrap();
    thread::sleep(Duration::from_millis(100));
    let mut second = UnixStream::connect(&socket).unwrap();
    second
        .set_read_timeout(Some(Duration::from_millis(300)))
        .unwrap();
    second.write_all(b"{\"path\":\"missing.wav\"}\n").unwrap();
    second.flush().unwrap();
    let mut byte = [0u8; 1];
    let error = second.read(&mut byte).unwrap_err();
    assert!(
        matches!(
            error.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
        ),
        "{error}"
    );

    drop(first);
    second
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut response = String::new();
    BufReader::new(second).read_line(&mut response).unwrap();
    let value: Value = serde_json::from_str(&response).unwrap();
    assert_eq!(value["ok"], false);
    assert_eq!(value["error"]["kind"], "audio");
}

#[test]
fn times_out_a_slow_job_and_keeps_its_slot() {
    let dir = TempDir::new("timeout");
    let socket = dir.path().join("otolith.sock");
    let cache = dir.path().join("cache");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mirror = format!("http://{}/", listener.local_addr().unwrap());
    thread::spawn(move || {
        if let Ok((_stream, _)) = listener.accept() {
            thread::sleep(Duration::from_secs(5));
        }
    });
    let short_wav = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/audio/sample.wav");
    let mut server = Server::start(
        &socket,
        [
            "--language",
            "en",
            "--mirror",
            mirror.as_str(),
            "--model-dir",
            cache.to_str().unwrap(),
            "--idle-timeout",
            "10",
            "--max-jobs",
            "1",
            "--job-timeout",
            "1",
        ],
    );
    server.wait_ready();

    let response = send(&socket, &json!({"path": short_wav.to_str().unwrap()}));
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["kind"], "timeout", "{response}");

    let mut second = UnixStream::connect(&socket).unwrap();
    second
        .set_read_timeout(Some(Duration::from_millis(300)))
        .unwrap();
    second.write_all(b"{\"path\":\"missing.wav\"}\n").unwrap();
    second.flush().unwrap();
    let mut byte = [0u8; 1];
    let error = second.read(&mut byte).unwrap_err();
    assert!(
        matches!(
            error.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
        ),
        "timed-out job released its slot early: {error}"
    );
}

#[test]
fn refuses_live_socket_without_disturbing_server() {
    let dir = TempDir::new("live");
    let socket = dir.path().join("otolith.sock");
    let mut first = Server::start(&socket, ["--language", "en", "--idle-timeout", "5"]);
    first.wait_ready();

    let second = Command::new(binary())
        .arg("serve")
        .arg("--socket")
        .arg(&socket)
        .args(["--language", "en"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&second.stderr);
    assert_eq!(second.status.code(), Some(1), "stderr: {stderr}");
    assert!(stderr.contains("already in use"), "stderr: {stderr}");

    let response = send(&socket, &json!({"path": "missing.wav"}));
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["kind"], "audio", "{response}");
}

#[test]
fn does_not_remove_a_replacement_socket() {
    let dir = TempDir::new("replacement");
    let socket = dir.path().join("otolith.sock");
    let mut server = Server::start(&socket, ["--language", "en", "--idle-timeout", "1"]);
    server.wait_ready();

    fs::remove_file(&socket).unwrap();
    let successor = UnixListener::bind(&socket).unwrap();
    let ino = fs::symlink_metadata(&socket).unwrap().ino();

    let status = server.wait_exit();
    let stderr = server.stderr();
    assert!(status.success(), "exit {status}: {stderr}");

    let metadata = fs::symlink_metadata(&socket).expect("replacement socket should remain");
    assert!(metadata.file_type().is_socket());
    assert_eq!(metadata.ino(), ino);
    drop(successor);
}

#[test]
fn concurrent_starts_leave_one_server() {
    let dir = TempDir::new("concurrent");
    let socket = dir.path().join("otolith.sock");
    let stale = UnixListener::bind(&socket).unwrap();
    drop(stale);

    let args = ["--language", "en", "--idle-timeout", "5"];
    let mut first = Server::start(&socket, args);
    let mut second = Server::start(&socket, args);
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut loser = None;
    while Instant::now() < deadline {
        for (index, server) in [&mut first, &mut second].into_iter().enumerate() {
            if let Some(status) = server.child.try_wait().unwrap() {
                let stderr = server.stderr();
                assert!(!status.success(), "server unexpectedly succeeded");
                assert!(stderr.contains("already in use"), "stderr: {stderr}");
                loser = Some(index);
                break;
            }
        }
        if loser.is_some() {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    let loser = loser.expect("one concurrent server should refuse to start");
    let winner = if loser == 0 { &mut second } else { &mut first };
    winner.wait_ready();
    let response = send(&socket, &json!({"path": "missing.wav"}));
    assert_eq!(response["error"]["kind"], "audio", "{response}");
}

#[test]
fn rejects_unresolvable_configured_language() {
    let dir = TempDir::new("bad-language");
    let socket = dir.path().join("otolith.sock");
    let output = Command::new(binary())
        .arg("serve")
        .arg("--socket")
        .arg(&socket)
        .args(["--language", "ckb"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(5));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("not supported by the selected model"),
        "{stderr}"
    );
    assert!(!socket.exists());
}

#[test]
fn rejects_request_languages_outside_the_model() {
    let dir = TempDir::new("request-language");
    let socket = dir.path().join("otolith.sock");
    let mut server = Server::start(&socket, ["--model", "en-ru-uk.tzf", "--idle-timeout", "5"]);
    server.wait_ready();

    let bad = send(
        &socket,
        &json!({"path": "missing.wav", "language": "garbage"}),
    );
    assert_eq!(bad["error"]["kind"], "language", "{bad}");

    let good = send(&socket, &json!({"path": "missing.wav", "language": "en"}));
    assert_eq!(good["error"]["kind"], "audio", "{good}");
}

#[test]
fn accepts_forced_language_variants_from_the_model() {
    let dir = TempDir::new("variants");
    let socket = dir.path().join("otolith.sock");
    let mut server = Server::start(&socket, ["--language", "zh", "--idle-timeout", "5"]);
    server.wait_ready();

    let accepted = send(
        &socket,
        &json!({"path": "missing.wav", "language": "zh-Hans"}),
    );
    assert_eq!(accepted["error"]["kind"], "audio", "{accepted}");

    let rejected = send(
        &socket,
        &json!({"path": "missing.wav", "language": "zh-Hant"}),
    );
    assert_eq!(rejected["error"]["kind"], "language", "{rejected}");

    let other = send(&socket, &json!({"path": "missing.wav", "language": "en"}));
    assert_eq!(other["error"]["kind"], "language", "{other}");
}

#[test]
fn serve_requires_a_target() {
    let dir = TempDir::new("usage");
    let output = Command::new(binary())
        .args(["serve", "--socket"])
        .arg(dir.path().join("sock"))
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("--language") && stderr.contains("--model"));
}

#[test]
#[ignore = "needs downloaded models"]
fn shares_one_model_across_concurrent_requests() {
    let model_dir = if let Ok(dir) = std::env::var("OTOLITH_MODEL_DIR") {
        PathBuf::from(dir)
    } else {
        PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".cache/otolith/models")
    };
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fleurs");
    let tsv = fs::read_to_string(fixtures.join("en.tsv")).unwrap();
    let clip_name = tsv.lines().next().unwrap().split('\t').next().unwrap();
    let clip = fixtures.join("en").join(clip_name);
    let dir = TempDir::new("models");
    let socket = dir.path().join("otolith.sock");
    let mut server = Server::start(
        &socket,
        [
            "--model",
            "en-ru-uk.tzf",
            "--model-dir",
            model_dir.to_str().unwrap(),
            "--idle-timeout",
            "30",
            "--max-jobs",
            "2",
            "--job-timeout",
            "120",
        ],
    );
    server.wait_ready();

    let clip = clip.to_str().unwrap().to_string();
    let requests = [
        json!({
            "path": clip,
            "language": "en",
            "beam": 2,
            "vocabulary": ["beer"],
        }),
        json!({"path": clip}),
    ];
    let handles: Vec<_> = requests
        .into_iter()
        .map(|request| {
            let socket = socket.clone();
            thread::spawn(move || send(&socket, &request))
        })
        .collect();

    for handle in handles {
        let response = handle.join().unwrap();
        assert_eq!(response["ok"], true, "{response}");
        assert_eq!(response["language"], "en");
        let text = response["text"].as_str().unwrap().to_lowercase();
        assert!(text.contains("beer"), "text: {text}");
        assert!(!response["words"].as_array().unwrap().is_empty());
        assert!(response["srt"].as_str().unwrap().starts_with("1\n00:00:"));
        assert!(response["vtt"].as_str().unwrap().starts_with("WEBVTT\n\n"));
    }
}
