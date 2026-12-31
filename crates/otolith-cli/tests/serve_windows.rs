#![cfg(windows)]

mod common;

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use common::{Server, TempDir, binary, write_silence_wav};
use serde_json::{Value, json};

fn pipe_path(label: &str) -> PathBuf {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    PathBuf::from(format!(
        r"\\.\pipe\otolith-test-{label}-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ))
}

impl Server {
    fn start(pipe: &Path, args: &[&str]) -> Self {
        let child = Command::new(binary())
            .arg("serve")
            .arg("--socket")
            .arg(pipe)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        Self {
            child,
            endpoint: pipe.to_path_buf(),
        }
    }

    fn wait_ready(&mut self) {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                let stderr = self.stderr();
                panic!("server exited early with {status}: {stderr}");
            }
            if let Ok(stream) = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&self.endpoint)
            {
                drop(stream);
                return;
            }
            assert!(
                Instant::now() < deadline,
                "server did not listen on {}",
                self.endpoint.display()
            );
            thread::sleep(Duration::from_millis(20));
        }
    }
}

fn connect(pipe: &Path) -> File {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match OpenOptions::new().read(true).write(true).open(pipe) {
            Ok(stream) => return stream,
            // ERROR_PIPE_BUSY while the server creates its next listening instance.
            Err(error) if error.raw_os_error() == Some(231) && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(10));
            }
            Err(error) => panic!("connect to {}: {error}", pipe.display()),
        }
    }
}

fn send_line(pipe: &Path, line: &str) -> Value {
    let mut stream = connect(pipe);
    stream.write_all(line.as_bytes()).unwrap();
    if !line.ends_with('\n') {
        stream.write_all(b"\n").unwrap();
    }
    stream.flush().unwrap();
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut response = String::new();
        let result = BufReader::new(stream).read_line(&mut response);
        let _ = sender.send((result.map(|_| ()), response));
    });
    let (result, response) = receiver
        .recv_timeout(Duration::from_secs(10))
        .expect("timed out waiting for response");
    result.unwrap();
    serde_json::from_str(&response)
        .unwrap_or_else(|error| panic!("invalid response {response:?}: {error}"))
}

fn send(pipe: &Path, request: &Value) -> Value {
    send_line(pipe, &request.to_string())
}

#[test]
fn serves_on_private_pipe_and_exits_when_idle() {
    let pipe = pipe_path("idle");
    let mut server = Server::start(&pipe, &["--language", "en", "--idle-timeout", "1"]);
    server.wait_ready();

    let response = send(&pipe, &json!({"path": "missing.wav"}));
    assert_eq!(response["error"]["kind"], "audio", "{response}");

    let status = server.wait_exit();
    let stderr = server.stderr();
    assert!(status.success(), "exit {status}: {stderr}");
}

#[test]
fn uses_otolith_socket_env() {
    let pipe = pipe_path("pipe-env");
    let child = Command::new(binary())
        .args(["serve", "--language", "en", "--idle-timeout", "5"])
        .env("OTOLITH_SOCKET", &pipe)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut server = Server {
        child,
        endpoint: pipe.clone(),
    };
    server.wait_ready();

    let response = send(&pipe, &json!({"path": "missing.wav"}));
    assert_eq!(response["error"]["kind"], "audio", "{response}");
}

#[test]
fn default_pipe_path_uses_sanitized_username() {
    let username = format!("otolith test {}", std::process::id());
    let sanitized = username.replace(' ', "_");
    let pipe = PathBuf::from(format!(r"\\.\pipe\otolith-{sanitized}"));
    let child = Command::new(binary())
        .args(["serve", "--language", "en", "--idle-timeout", "1"])
        .env_remove("OTOLITH_SOCKET")
        .env("USERNAME", &username)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut server = Server {
        child,
        endpoint: pipe.clone(),
    };
    server.wait_ready();

    let response = send(&pipe, &json!({"path": "missing.wav"}));
    assert_eq!(response["error"]["kind"], "audio", "{response}");
}

#[test]
fn times_out_idle_request_and_answers_next_request() {
    let pipe = pipe_path("request-timeout");
    let mut server = Server::start(&pipe, &["--language", "en", "--idle-timeout", "30"]);
    server.wait_ready();

    let stream = connect(&pipe);
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut response = String::new();
        let result = BufReader::new(stream).read_line(&mut response);
        let _ = sender.send((result.map(|_| ()), response));
    });
    let (result, response) = receiver
        .recv_timeout(Duration::from_secs(20))
        .expect("server did not time out the idle request");
    result.unwrap();
    let value: Value = serde_json::from_str(&response).unwrap();
    assert_eq!(value["ok"], false, "{value}");
    assert_eq!(value["error"]["kind"], "timeout", "{value}");

    let next = send(&pipe, &json!({"path": "missing.wav"}));
    assert_eq!(next["error"]["kind"], "audio", "{next}");
}

#[test]
fn rejects_non_pipe_socket_path() {
    let dir = TempDir::new("usage");
    let socket = dir.path().join("otolith.sock");
    let output = Command::new(binary())
        .arg("serve")
        .arg("--socket")
        .arg(&socket)
        .args(["--language", "en"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("named pipe"), "stderr: {stderr}");
}

#[test]
fn rejects_bad_requests_and_enforces_limits() {
    let dir = TempDir::new("limits");
    let pipe = pipe_path("limits");
    let source = dir.path().join("source");
    fs::create_dir(&source).unwrap();
    let cache = dir.path().join("cache");
    let big_file = dir.path().join("big.bin");
    fs::write(&big_file, vec![0u8; 300_001]).unwrap();
    let long_wav = dir.path().join("long.wav");
    write_silence_wav(&long_wav, 2.5);
    let short_wav = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/audio/sample.wav");

    let mut server = Server::start(
        &pipe,
        &[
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

    let invalid_json = send_line(&pipe, "{");
    assert_eq!(invalid_json["ok"], false);
    assert_eq!(invalid_json["error"]["kind"], "usage");

    let empty = send_line(&pipe, "");
    assert_eq!(empty["error"]["kind"], "usage");

    let oversized = send_line(&pipe, &"x".repeat(65_537));
    assert_eq!(oversized["error"]["kind"], "usage");
    assert!(
        oversized["error"]["message"]
            .as_str()
            .unwrap()
            .contains("request exceeds"),
        "{oversized}"
    );

    let missing_path = send(&pipe, &json!({}));
    assert_eq!(missing_path["error"]["kind"], "usage");

    let bad_beam = send(&pipe, &json!({"path": "missing.wav", "beam": 0}));
    assert_eq!(bad_beam["error"]["kind"], "usage");

    let wrong_language = send(&pipe, &json!({"path": "missing.wav", "language": "ru"}));
    assert_eq!(wrong_language["error"]["kind"], "language");

    let missing_file = send(&pipe, &json!({"path": "missing.wav"}));
    assert_eq!(missing_file["error"]["kind"], "audio");

    let too_big = send(&pipe, &json!({"path": big_file.to_str().unwrap()}));
    assert_eq!(too_big["error"]["kind"], "limit");

    let too_long = send(&pipe, &json!({"path": long_wav.to_str().unwrap()}));
    assert_eq!(too_long["error"]["kind"], "limit");

    let no_model = send(&pipe, &json!({"path": short_wav.to_str().unwrap()}));
    assert_eq!(no_model["error"]["kind"], "model", "{no_model}");
}

#[test]
fn waits_for_a_free_job_slot() {
    let dir = TempDir::new("slots");
    let pipe = pipe_path("slots");
    let source = dir.path().join("source");
    fs::create_dir(&source).unwrap();
    let cache = dir.path().join("cache");
    let mut server = Server::start(
        &pipe,
        &[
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

    let first = connect(&pipe);
    thread::sleep(Duration::from_millis(100));
    let mut second = connect(&pipe);
    second.write_all(b"{\"path\":\"missing.wav\"}\n").unwrap();
    second.flush().unwrap();
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut response = String::new();
        let result = BufReader::new(second).read_line(&mut response);
        let _ = sender.send((result.map(|_| ()), response));
    });
    assert!(
        receiver.recv_timeout(Duration::from_millis(300)).is_err(),
        "second request ran while the only job slot was busy"
    );

    drop(first);
    let (result, response) = receiver
        .recv_timeout(Duration::from_secs(5))
        .expect("second request did not run after the slot freed");
    result.unwrap();
    let value: Value = serde_json::from_str(&response).unwrap();
    assert_eq!(value["ok"], false);
    assert_eq!(value["error"]["kind"], "audio");
}

#[test]
fn refuses_live_pipe_without_disturbing_server() {
    let pipe = pipe_path("live");
    let mut first = Server::start(&pipe, &["--language", "en", "--idle-timeout", "5"]);
    first.wait_ready();

    let second = Command::new(binary())
        .arg("serve")
        .arg("--socket")
        .arg(&pipe)
        .args(["--language", "en"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&second.stderr);
    assert_eq!(second.status.code(), Some(1), "stderr: {stderr}");
    assert!(stderr.contains("already in use"), "stderr: {stderr}");

    let response = send(&pipe, &json!({"path": "missing.wav"}));
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["kind"], "audio", "{response}");
}

#[test]
fn concurrent_starts_leave_one_server() {
    let pipe = pipe_path("concurrent");
    let args = ["--language", "en", "--idle-timeout", "5"];
    let mut first = Server::start(&pipe, &args);
    let mut second = Server::start(&pipe, &args);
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
    let response = send(&pipe, &json!({"path": "missing.wav"}));
    assert_eq!(response["error"]["kind"], "audio", "{response}");
}
