use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use otolith::{Engine, Error, Options, SAMPLE_RATE, Transcript, decode_file_with_limit};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    CliError, MAX_BEAM, ModelOptions, ServeArgs, model_manager, resolve_language,
    selected_languages, validate_target,
};

const MAX_REQUEST_BYTES: usize = 64 * 1024;
const REQUEST_IO_TIMEOUT: Duration = Duration::from_secs(15);
const ACCEPT_POLL_INTERVAL: Duration = Duration::from_millis(20);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    path: String,
    language: Option<String>,
    beam: Option<usize>,
    #[serde(default)]
    vocabulary: Vec<String>,
}

enum ServeError {
    Usage(String),
    Audio(String),
    Model(String),
    Language(String),
    Limit(String),
    Timeout(String),
    Io(String),
    Internal(String),
}

impl ServeError {
    fn kind(&self) -> &'static str {
        match self {
            Self::Usage(_) => "usage",
            Self::Audio(_) => "audio",
            Self::Model(_) => "model",
            Self::Language(_) => "language",
            Self::Limit(_) => "limit",
            Self::Timeout(_) => "timeout",
            Self::Io(_) => "io",
            Self::Internal(_) => "internal",
        }
    }

    fn message(&self) -> &str {
        match self {
            Self::Usage(message)
            | Self::Audio(message)
            | Self::Model(message)
            | Self::Language(message)
            | Self::Limit(message)
            | Self::Timeout(message)
            | Self::Io(message)
            | Self::Internal(message) => message,
        }
    }

    fn json(&self) -> Value {
        json!({
            "ok": false,
            "error": {
                "kind": self.kind(),
                "message": self.message(),
            },
        })
    }
}

impl From<Error> for ServeError {
    fn from(error: Error) -> Self {
        match error {
            Error::Audio(message) => Self::Audio(message),
            Error::Model(message) => Self::Model(message),
            Error::Language(message) => Self::Language(message),
            Error::Limit(message) => Self::Limit(message),
        }
    }
}

struct Context {
    manager: otolith::ModelManager,
    language: Option<String>,
    languages: Vec<String>,
    model: Option<String>,
    threads: Option<usize>,
    max_file_bytes: u64,
    max_samples: usize,
    job_timeout: Duration,
    engine: Mutex<Option<Arc<Engine>>>,
}

impl Context {
    fn engine(&self) -> Result<Arc<Engine>, ServeError> {
        let mut slot = lock(&self.engine);
        if let Some(engine) = slot.as_ref() {
            return Ok(Arc::clone(engine));
        }
        let paths = match (&self.language, &self.model) {
            (Some(code), None) => self.manager.engine_paths(code)?,
            (None, Some(name)) | (Some(_), Some(name)) => {
                self.manager.engine_paths_for_asset(name)?
            }
            (None, None) => unreachable!("target validated at startup"),
        };
        let mut engine = Engine::from_files(paths)?;
        if let Some(threads) = self.threads {
            engine.set_threads(threads);
        }
        let engine = Arc::new(engine);
        *slot = Some(Arc::clone(&engine));
        Ok(engine)
    }
}

struct State {
    inner: Mutex<StateInner>,
    ready: Condvar,
}

struct StateInner {
    active: usize,
    last_activity: Instant,
}

impl State {
    fn new() -> Self {
        Self {
            inner: Mutex::new(StateInner {
                active: 0,
                last_activity: Instant::now(),
            }),
            ready: Condvar::new(),
        }
    }

    fn acquire(self: &Arc<Self>) -> Slot {
        lock(&self.inner).active += 1;
        Slot {
            state: Arc::clone(self),
        }
    }
}

// A slot counts an accepted request until the handler has written its response
// and any background job is done, so concurrency and idle exit stay honest.
struct Slot {
    state: Arc<State>,
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut inner = lock(&self.state.inner);
        inner.active -= 1;
        inner.last_activity = Instant::now();
        drop(inner);
        self.state.ready.notify_all();
    }
}

trait Connection: Read + Write + Send + 'static {
    fn set_nonblocking(&mut self, nonblocking: bool) -> io::Result<()>;
    fn set_read_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()>;
    fn set_write_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()>;
}

trait Listener {
    type Stream: Connection;

    fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()>;
    fn accept(&self) -> io::Result<Self::Stream>;
}

struct ServeConfig {
    context: Arc<Context>,
    state: Arc<State>,
    idle_timeout: Duration,
    max_jobs: usize,
}

fn prepare(args: &ServeArgs, model_options: &ModelOptions) -> Result<ServeConfig, CliError> {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: mallopt only tunes the process allocator before any thread starts.
    let _ = unsafe { libc::mallopt(libc::M_ARENA_MAX, 1) };
    if args.language.is_none() && args.model.is_none() {
        return Err(CliError::usage(
            "specify --language <CODE> or --model <NAME>",
        ));
    }
    if args.max_jobs == 0 {
        return Err(CliError::usage("--max-jobs must be at least 1"));
    }
    if args.max_file_bytes == 0 {
        return Err(CliError::usage("--max-file-bytes must be at least 1"));
    }
    if args.max_duration == 0 {
        return Err(CliError::usage("--max-duration must be at least 1"));
    }
    if args.job_timeout == 0 {
        return Err(CliError::usage("--job-timeout must be at least 1"));
    }
    if args.threads == Some(0) {
        return Err(CliError::usage("--threads must be at least 1"));
    }
    let manager = model_manager(model_options)?;
    validate_target(&manager, args.language.as_deref(), args.model.as_deref())?;
    let languages = selected_languages(&manager, args.language.as_deref(), args.model.as_deref())?;
    let context = Arc::new(Context {
        manager,
        language: args.language.clone(),
        languages,
        model: args.model.clone(),
        threads: args.threads,
        max_file_bytes: args.max_file_bytes,
        max_samples: usize::try_from(args.max_duration.saturating_mul(u64::from(SAMPLE_RATE)))
            .unwrap_or(usize::MAX),
        job_timeout: Duration::from_secs(args.job_timeout),
        engine: Mutex::new(None),
    });
    Ok(ServeConfig {
        context,
        state: Arc::new(State::new()),
        idle_timeout: Duration::from_secs(args.idle_timeout),
        max_jobs: args.max_jobs,
    })
}

fn serve_loop<L: Listener>(
    listener: L,
    context: Arc<Context>,
    state: Arc<State>,
    idle_timeout: Duration,
    max_jobs: usize,
) -> Result<(), CliError> {
    listener
        .set_nonblocking(true)
        .map_err(|error| CliError::io("set listener non-blocking", error))?;
    loop {
        {
            let inner = lock(&state.inner);
            if inner.active >= max_jobs {
                let _inner = state
                    .ready
                    .wait(inner)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                continue;
            }
        }
        match listener.accept() {
            Ok(mut stream) => {
                if let Err(error) = stream.set_nonblocking(false) {
                    eprintln!("error: accept connection: {error}");
                    continue;
                }
                let slot = state.acquire();
                let handler_context = Arc::clone(&context);
                let handler = move || handle_connection(stream, handler_context, slot);
                if let Err(error) = thread::Builder::new()
                    .name("otolith-request".into())
                    .spawn(handler)
                {
                    eprintln!("error: start connection thread: {error}");
                }
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                let inner = lock(&state.inner);
                if !idle_timeout.is_zero()
                    && inner.active == 0
                    && inner.last_activity.elapsed() >= idle_timeout
                {
                    return Ok(());
                }
                let wait = if inner.active == 0 && !idle_timeout.is_zero() {
                    idle_timeout
                        .saturating_sub(inner.last_activity.elapsed())
                        .min(ACCEPT_POLL_INTERVAL)
                } else {
                    ACCEPT_POLL_INTERVAL
                };
                drop(inner);
                if !wait.is_zero() {
                    thread::sleep(wait);
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(CliError::io("accept connection", error)),
        }
    }
}

fn handle_connection<S: Connection>(mut stream: S, context: Arc<Context>, slot: Slot) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(REQUEST_IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(REQUEST_IO_TIMEOUT));
    let request = match read_request(&mut stream) {
        Ok(request) => request,
        Err(error) => {
            let _ = write_response(&mut stream, &error.json());
            return;
        }
    };
    // Both the handler and the job thread hold the slot. A normal response keeps
    // the request counted until the response is written; a timed-out job keeps it
    // in the background until it finishes.
    // shortcut: timeout only stops waiting for the job, it does not cancel
    // the running transcription; upgrade when the engine can be cancelled.
    let slot = Arc::new(slot);
    let job_slot = Arc::clone(&slot);
    let (sender, receiver) = mpsc::channel();
    let job_context = Arc::clone(&context);
    let spawned = thread::Builder::new()
        .name("otolith-job".into())
        .spawn(move || {
            let result = transcribe_request(request, &job_context);
            let _ = sender.send(result);
            drop(job_slot);
        });
    if let Err(error) = spawned {
        let error = ServeError::Internal(format!("start job thread: {error}"));
        let _ = write_response(&mut stream, &error.json());
        return;
    }
    let result = receiver.recv_timeout(context.job_timeout);
    let response = match result {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(error),
        Err(RecvTimeoutError::Timeout) => Err(ServeError::Timeout(format!(
            "job exceeded {} seconds",
            context.job_timeout.as_secs()
        ))),
        Err(RecvTimeoutError::Disconnected) => {
            Err(ServeError::Internal("job ended without a result".into()))
        }
    };
    match response {
        Ok(value) => {
            let _ = write_response(&mut stream, &value);
        }
        Err(error) => {
            let _ = write_response(&mut stream, &error.json());
        }
    }
}

fn read_request(stream: &mut impl Read) -> Result<Request, ServeError> {
    let mut reader = BufReader::new(stream.take((MAX_REQUEST_BYTES + 1) as u64));
    let mut line = Vec::new();
    reader.read_until(b'\n', &mut line).map_err(|error| {
        if matches!(
            error.kind(),
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
        ) {
            ServeError::Timeout("request timed out".into())
        } else {
            ServeError::Io(format!("read request: {error}"))
        }
    })?;
    if line.len() > MAX_REQUEST_BYTES {
        return Err(ServeError::Usage(format!(
            "request exceeds {MAX_REQUEST_BYTES} bytes"
        )));
    }
    if line.iter().all(u8::is_ascii_whitespace) {
        return Err(ServeError::Usage("empty request".into()));
    }
    serde_json::from_slice(&line)
        .map_err(|error| ServeError::Usage(format!("invalid request: {error}")))
}

fn write_response(stream: &mut impl Write, response: &Value) -> io::Result<()> {
    let mut data = serde_json::to_vec(response).map_err(io::Error::other)?;
    data.push(b'\n');
    stream.write_all(&data)?;
    stream.flush()
}

fn transcribe_request(request: Request, context: &Context) -> Result<Value, ServeError> {
    let Request {
        path,
        language,
        beam,
        vocabulary,
    } = request;
    if path.is_empty() {
        return Err(ServeError::Usage("path is empty".into()));
    }
    if beam == Some(0) {
        return Err(ServeError::Usage("beam must be at least 1".into()));
    }
    if beam.is_some_and(|beam| beam > MAX_BEAM) {
        return Err(ServeError::Usage(format!(
            "beam must be at most {MAX_BEAM}"
        )));
    }
    let language = request_language(context.language.as_deref(), language, &context.languages)?;
    let metadata =
        fs::metadata(&path).map_err(|error| ServeError::Audio(format!("{path}: {error}")))?;
    if !metadata.is_file() {
        return Err(ServeError::Audio(format!("{path}: not a regular file")));
    }
    if metadata.len() > context.max_file_bytes {
        return Err(ServeError::Limit(format!(
            "file {path:?} is {} bytes; limit is {} bytes",
            metadata.len(),
            context.max_file_bytes
        )));
    }
    let pcm = decode_file_with_limit(&path, context.max_samples).map_err(|error| match error {
        Error::Limit(message) => ServeError::Limit(format!("audio in {path:?}: {message}")),
        error => ServeError::from(error),
    })?;
    let engine = context.engine()?;
    let mut options = Options::default();
    if let Some(language) = language {
        options = options.language(language);
    }
    if let Some(beam) = beam {
        options = options.beam(beam);
    }
    if !vocabulary.is_empty() {
        options = options.vocabulary(vocabulary);
    }
    let transcript = engine.transcribe(&pcm, &options)?;
    Ok(success_response(&transcript))
}

fn request_language(
    forced: Option<&str>,
    requested: Option<String>,
    languages: &[String],
) -> Result<Option<String>, ServeError> {
    match forced {
        Some(forced) => {
            if let Some(requested) = requested.as_deref() {
                let Some(forced_language) = resolve_language(languages, forced) else {
                    return Err(ServeError::Language(format!(
                        "language {forced:?} is not supported by the selected model"
                    )));
                };
                if resolve_language(languages, requested) != Some(forced_language) {
                    return Err(ServeError::Language(format!(
                        "server is configured for language {forced:?}, not {requested:?}"
                    )));
                }
            }
            Ok(Some(forced.to_string()))
        }
        None => {
            if let Some(requested) = requested.as_deref()
                && resolve_language(languages, requested).is_none()
            {
                return Err(ServeError::Language(format!(
                    "language {requested:?} is not supported by the loaded model"
                )));
            }
            Ok(requested.to_owned())
        }
    }
}

fn success_response(transcript: &Transcript) -> Value {
    let words: Vec<Value> = transcript
        .words()
        .iter()
        .map(|word| {
            json!({
                "text": &word.text,
                "start": word.start,
                "end": word.end,
                "join": word.join,
            })
        })
        .collect();
    json!({
        "ok": true,
        "language": transcript.language(),
        "text": transcript.text(),
        "words": words,
        "srt": transcript.to_srt(),
        "vtt": transcript.to_vtt(),
    })
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(unix)]
mod unix {
    use std::fs::{self, File, OpenOptions, Permissions};
    use std::io;
    use std::os::unix::fs::{
        DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt,
    };
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};

    use super::{Connection, Listener, ModelOptions, ServeArgs, ServeConfig, prepare, serve_loop};
    use crate::{CliError, EXIT_IO};

    impl Connection for UnixStream {
        fn set_nonblocking(&mut self, nonblocking: bool) -> io::Result<()> {
            UnixStream::set_nonblocking(self, nonblocking)
        }

        fn set_read_timeout(&mut self, timeout: Option<std::time::Duration>) -> io::Result<()> {
            UnixStream::set_read_timeout(self, timeout)
        }

        fn set_write_timeout(&mut self, timeout: Option<std::time::Duration>) -> io::Result<()> {
            UnixStream::set_write_timeout(self, timeout)
        }
    }

    struct SocketListener(UnixListener);

    impl Listener for SocketListener {
        type Stream = UnixStream;

        fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()> {
            self.0.set_nonblocking(nonblocking)
        }

        fn accept(&self) -> io::Result<UnixStream> {
            self.0.accept().map(|(stream, _)| stream)
        }
    }

    struct SocketGuard {
        path: PathBuf,
        lock_path: PathBuf,
        dev: u64,
        ino: u64,
    }

    impl Drop for SocketGuard {
        fn drop(&mut self) {
            let Ok(lock) = open_socket_lock(&self.lock_path) else {
                return;
            };
            if lock.lock().is_err() {
                return;
            }
            if let Ok(metadata) = fs::symlink_metadata(&self.path)
                && metadata.file_type().is_socket()
                && metadata.dev() == self.dev
                && metadata.ino() == self.ino
            {
                let _ = fs::remove_file(&self.path);
            }
            let _ = lock.unlock();
        }
    }

    fn socket_lock_path(path: &Path) -> Result<PathBuf, CliError> {
        let file_name = path
            .file_name()
            .ok_or_else(|| CliError::usage("socket path has no file name"))?;
        let mut lock_name = std::ffi::OsString::from(".");
        lock_name.push(file_name);
        lock_name.push(".lock");
        Ok(path.with_file_name(lock_name))
    }

    fn open_socket_lock(lock_path: &Path) -> io::Result<File> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(lock_path)?;
        let metadata = file.metadata()?;
        // SAFETY: geteuid has no preconditions and only reads process credentials.
        let euid = unsafe { libc::geteuid() };
        if !metadata.is_file() || metadata.uid() != euid {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "socket lock is not a regular file owned by the current user",
            ));
        }
        file.set_permissions(Permissions::from_mode(0o600))?;
        Ok(file)
    }

    pub(crate) fn serve(args: ServeArgs, model_options: &ModelOptions) -> Result<(), CliError> {
        let ServeConfig {
            context,
            state,
            idle_timeout,
            max_jobs,
        } = prepare(&args, model_options)?;
        let socket_path = match args.socket {
            Some(path) => path,
            None => default_socket_path()?,
        };
        let (listener, _socket_guard) = bind_socket(&socket_path)?;

        eprintln!("otolith serve listening on {}", socket_path.display());
        serve_loop(listener, context, state, idle_timeout, max_jobs)
    }

    fn default_socket_path() -> Result<PathBuf, CliError> {
        if let Some(path) = std::env::var_os("OTOLITH_SOCKET").filter(|value| !value.is_empty()) {
            return Ok(PathBuf::from(path));
        }
        if let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR").filter(|value| !value.is_empty()) {
            return Ok(PathBuf::from(dir).join("otolith.sock"));
        }
        let home = std::env::var_os("HOME")
            .filter(|value| !value.is_empty())
            .or_else(|| std::env::var_os("USERPROFILE").filter(|value| !value.is_empty()));
        let Some(home) = home else {
            return Err(CliError::new(
                EXIT_IO,
                "cannot determine default socket path; use --socket or OTOLITH_SOCKET",
            ));
        };
        Ok(PathBuf::from(home).join(".cache/otolith/otolith.sock"))
    }

    fn bind_socket(path: &Path) -> Result<(SocketListener, SocketGuard), CliError> {
        if path.as_os_str().is_empty() {
            return Err(CliError::usage("socket path is empty"));
        }
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(parent)
                .map_err(|error| {
                    CliError::io(
                        &format!("create socket directory {}", parent.display()),
                        error,
                    )
                })?;
        }
        let lock_path = socket_lock_path(path)?;
        let lock = open_socket_lock(&lock_path).map_err(|error| {
            CliError::io(&format!("open socket lock {}", lock_path.display()), error)
        })?;
        lock.lock().map_err(|error| {
            CliError::io(&format!("lock socket {}", lock_path.display()), error)
        })?;
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.file_type().is_socket() => match UnixStream::connect(path) {
                Ok(_) => {
                    return Err(CliError::new(
                        EXIT_IO,
                        format!("socket {} is already in use", path.display()),
                    ));
                }
                Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => {
                    if let Err(error) = fs::remove_file(path)
                        && error.kind() != io::ErrorKind::NotFound
                    {
                        return Err(CliError::io(
                            &format!("remove stale socket {}", path.display()),
                            error,
                        ));
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => {
                    return Err(CliError::io(
                        &format!("connect existing socket {}", path.display()),
                        error,
                    ));
                }
            },
            Ok(_) => {
                return Err(CliError::new(
                    EXIT_IO,
                    format!("socket path {} exists and is not a socket", path.display()),
                ));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(CliError::io(
                    &format!("inspect socket path {}", path.display()),
                    error,
                ));
            }
        }
        // SAFETY: bind runs at startup before any thread is spawned; the old
        // process umask is restored right after, so the socket is born 0600.
        let previous_umask = unsafe { libc::umask(0o177) };
        let bound = UnixListener::bind(path);
        unsafe { libc::umask(previous_umask) };
        let listener = bound
            .map_err(|error| CliError::io(&format!("bind socket {}", path.display()), error))?;
        let metadata = fs::symlink_metadata(path).map_err(|error| {
            let _ = fs::remove_file(path);
            CliError::io(&format!("inspect bound socket {}", path.display()), error)
        })?;
        let dev = metadata.dev();
        let ino = metadata.ino();
        fs::set_permissions(path, Permissions::from_mode(0o600)).map_err(|error| {
            let _ = fs::remove_file(path);
            CliError::io(&format!("set socket permissions {}", path.display()), error)
        })?;
        let guard = SocketGuard {
            path: path.to_path_buf(),
            lock_path,
            dev,
            ino,
        };
        let _ = lock.unlock();
        Ok((SocketListener(listener), guard))
    }
}

#[cfg(windows)]
mod windows {
    use std::io::{self, Read, Write};
    use std::mem::{self, size_of};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use std::path::{Path, PathBuf};
    use std::ptr::null_mut;
    use std::sync::mpsc::{self, SyncSender, TryRecvError};
    use std::thread;
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{
        ERROR_ACCESS_DENIED, ERROR_IO_PENDING, ERROR_NO_DATA, ERROR_PIPE_BUSY,
        ERROR_PIPE_CONNECTED, HANDLE, HLOCAL, INVALID_HANDLE_VALUE, LocalFree, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX, ReadFile,
        WriteFile,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{CreateEventW, INFINITE, WaitForSingleObject};

    use super::{Connection, Listener, ModelOptions, ServeArgs, ServeConfig, prepare, serve_loop};
    use crate::{CliError, EXIT_IO};

    const PIPE_SDDL: &str = "D:P(A;;GA;;;OW)";
    const PIPE_BUFFER_BYTES: u32 = 128 * 1024;

    struct PipeStream {
        handle: OwnedHandle,
        read_timeout: Option<Duration>,
        write_timeout: Option<Duration>,
    }

    impl PipeStream {
        fn new(handle: OwnedHandle) -> Self {
            Self {
                handle,
                read_timeout: None,
                write_timeout: None,
            }
        }

        fn io(&mut self, pointer: *mut u8, length: usize, write: bool) -> io::Result<usize> {
            let timeout = if write {
                self.write_timeout
            } else {
                self.read_timeout
            };
            let event = create_event()?;
            let mut overlapped: OVERLAPPED = unsafe { mem::zeroed() };
            overlapped.hEvent = event.as_raw_handle() as HANDLE;
            let mut transferred = 0u32;
            let handle = self.handle.as_raw_handle() as HANDLE;
            let length = u32::try_from(length)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "buffer too large"))?;
            // SAFETY: pointer/length describe the live buffer for this call; overlapped is
            // pinned on this stack frame until the operation completes or is cancelled.
            let result = unsafe {
                if write {
                    WriteFile(handle, pointer, length, &mut transferred, &mut overlapped)
                } else {
                    ReadFile(handle, pointer, length, &mut transferred, &mut overlapped)
                }
            };
            if result != 0 {
                return Ok(transferred as usize);
            }
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                return Err(error);
            }
            let milliseconds = match timeout {
                Some(timeout) => {
                    let millis = timeout.as_millis();
                    if millis == 0 {
                        1
                    } else {
                        millis.min(u128::from(u32::MAX - 1)) as u32
                    }
                }
                None => INFINITE,
            };
            // SAFETY: event is an owned handle created with CreateEventW.
            let wait =
                unsafe { WaitForSingleObject(event.as_raw_handle() as HANDLE, milliseconds) };
            if wait == WAIT_OBJECT_0 {
                let mut bytes = 0u32;
                // SAFETY: overlapped is live and the operation has completed.
                let result = unsafe { GetOverlappedResult(handle, &overlapped, &mut bytes, 1) };
                if result == 0 {
                    return Err(io::Error::last_os_error());
                }
                return Ok(bytes as usize);
            }
            if wait == WAIT_TIMEOUT {
                // SAFETY: both handles belong to this stream and the overlapped structure is
                // still on this stack frame; wait for cancellation so it cannot outlive us.
                unsafe {
                    let _ = CancelIoEx(handle, &overlapped);
                    let mut bytes = 0u32;
                    let _ = GetOverlappedResult(handle, &overlapped, &mut bytes, 1);
                }
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "named pipe I/O timed out",
                ));
            }
            Err(io::Error::last_os_error())
        }
    }

    impl Read for PipeStream {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            if buffer.is_empty() {
                return Ok(0);
            }
            let pointer = buffer.as_mut_ptr();
            self.io(pointer, buffer.len(), false)
        }
    }

    impl Write for PipeStream {
        fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
            if buffer.is_empty() {
                return Ok(0);
            }
            self.io(buffer.as_ptr() as *mut u8, buffer.len(), true)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Connection for PipeStream {
        fn set_nonblocking(&mut self, _nonblocking: bool) -> io::Result<()> {
            Ok(())
        }

        fn set_read_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()> {
            self.read_timeout = timeout;
            Ok(())
        }

        fn set_write_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()> {
            self.write_timeout = timeout;
            Ok(())
        }
    }

    struct PipeListener {
        receiver: mpsc::Receiver<PipeStream>,
    }

    impl Listener for PipeListener {
        type Stream = PipeStream;

        fn set_nonblocking(&self, _nonblocking: bool) -> io::Result<()> {
            Ok(())
        }

        fn accept(&self) -> io::Result<PipeStream> {
            match self.receiver.try_recv() {
                Ok(stream) => Ok(stream),
                Err(TryRecvError::Empty) => Err(io::Error::from(io::ErrorKind::WouldBlock)),
                Err(TryRecvError::Disconnected) => {
                    Err(io::Error::other("named pipe listener stopped"))
                }
            }
        }
    }

    pub(crate) fn serve(args: ServeArgs, model_options: &ModelOptions) -> Result<(), CliError> {
        let ServeConfig {
            context,
            state,
            idle_timeout,
            max_jobs,
        } = prepare(&args, model_options)?;
        let pipe_path = match args.socket {
            Some(path) => path,
            None => default_pipe_path()?,
        };
        let listener = bind_pipe(&pipe_path)?;
        eprintln!("otolith serve listening on {}", pipe_path.display());
        serve_loop(listener, context, state, idle_timeout, max_jobs)
    }

    fn default_pipe_path() -> Result<PathBuf, CliError> {
        if let Some(path) = std::env::var_os("OTOLITH_SOCKET").filter(|value| !value.is_empty()) {
            return Ok(PathBuf::from(path));
        }
        let Some(user) = std::env::var("USERNAME")
            .ok()
            .filter(|value| !value.is_empty())
        else {
            return Err(CliError::new(
                EXIT_IO,
                "cannot determine default pipe name; use --socket or OTOLITH_SOCKET",
            ));
        };
        let user: String = user
            .chars()
            .map(|ch| {
                if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
                    ch
                } else {
                    '_'
                }
            })
            .collect();
        Ok(PathBuf::from(format!(r"\\.\pipe\otolith-{user}")))
    }

    fn pipe_name(path: &Path) -> Result<Vec<u16>, CliError> {
        let text = path
            .to_str()
            .ok_or_else(|| CliError::usage("pipe path is not valid UTF-8"))?;
        let prefix = r"\\.\pipe\";
        if !text
            .get(..prefix.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
        {
            return Err(CliError::usage(
                r"socket path must be a named pipe (\\.\pipe\name) on Windows",
            ));
        }
        let name = &text[prefix.len()..];
        if name.is_empty() || name.contains('\\') {
            return Err(CliError::usage(
                r"socket path must be a named pipe (\\.\pipe\name) on Windows",
            ));
        }
        Ok(path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect())
    }

    fn bind_pipe(path: &Path) -> Result<PipeListener, CliError> {
        let wide_name = pipe_name(path)?;
        let first = create_instance(&wide_name, true).map_err(|error| {
            if matches!(
                error.raw_os_error().map(|code| code as u32),
                Some(ERROR_ACCESS_DENIED | ERROR_PIPE_BUSY)
            ) {
                CliError::new(
                    EXIT_IO,
                    format!("pipe {} is already in use", path.display()),
                )
            } else {
                CliError::io(&format!("create pipe {}", path.display()), error)
            }
        })?;
        let (sender, receiver) = mpsc::sync_channel(8);
        thread::Builder::new()
            .name("otolith-accept".into())
            .spawn(move || accept_loop(first, wide_name, sender))
            .map_err(|error| {
                CliError::io(
                    &format!("start pipe accept thread {}", path.display()),
                    error,
                )
            })?;
        Ok(PipeListener { receiver })
    }

    fn create_event() -> io::Result<OwnedHandle> {
        // SAFETY: CreateEventW only creates a new unnamed event handle.
        let handle = unsafe { CreateEventW(null_mut(), 1, 0, null_mut()) };
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: handle is a fresh valid handle owned by us.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) })
    }

    fn create_instance(path: &[u16], first: bool) -> io::Result<OwnedHandle> {
        let sddl: Vec<u16> = PIPE_SDDL.encode_utf16().chain(std::iter::once(0)).collect();
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: sddl is NUL-terminated and descriptor receives an allocated SD.
        let result = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            )
        };
        if result == 0 {
            return Err(io::Error::last_os_error());
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let open_mode = PIPE_ACCESS_DUPLEX
            | FILE_FLAG_OVERLAPPED
            | if first {
                FILE_FLAG_FIRST_PIPE_INSTANCE
            } else {
                0
            };
        let pipe_mode =
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
        // SAFETY: path and security attributes live for the call; the returned handle is
        // checked before use.
        let handle = unsafe {
            CreateNamedPipeW(
                path.as_ptr(),
                open_mode,
                pipe_mode,
                PIPE_UNLIMITED_INSTANCES,
                PIPE_BUFFER_BYTES,
                PIPE_BUFFER_BYTES,
                0,
                &attributes,
            )
        };
        let error = io::Error::last_os_error();
        // SAFETY: descriptor was allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
        unsafe {
            LocalFree(descriptor as HLOCAL);
        }
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return Err(error);
        }
        // SAFETY: handle is a fresh valid pipe handle owned by us.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) })
    }

    fn wait_for_connection(handle: &OwnedHandle) -> io::Result<()> {
        let event = create_event()?;
        let mut overlapped: OVERLAPPED = unsafe { mem::zeroed() };
        overlapped.hEvent = event.as_raw_handle() as HANDLE;
        let raw = handle.as_raw_handle() as HANDLE;
        // SAFETY: overlapped is live for the call and event is a valid handle.
        let result = unsafe { ConnectNamedPipe(raw, &mut overlapped) };
        if result != 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error().map(|code| code as u32) {
            // A peer that connected and closed before ConnectNamedPipe ran is harmless:
            // hand the disconnected instance to the handler, which reads EOF and drops it.
            Some(ERROR_PIPE_CONNECTED | ERROR_NO_DATA) => Ok(()),
            Some(ERROR_IO_PENDING) => {
                // SAFETY: event belongs to this call; overlapped stays live while waiting.
                let wait =
                    unsafe { WaitForSingleObject(event.as_raw_handle() as HANDLE, INFINITE) };
                if wait != WAIT_OBJECT_0 {
                    return Err(io::Error::last_os_error());
                }
                let mut bytes = 0u32;
                // SAFETY: the pending ConnectNamedPipe completed before the event fired.
                let result = unsafe { GetOverlappedResult(raw, &overlapped, &mut bytes, 1) };
                if result == 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            }
            _ => Err(error),
        }
    }

    fn accept_loop(first: OwnedHandle, path: Vec<u16>, sender: SyncSender<PipeStream>) {
        let mut pending = first;
        loop {
            if let Err(error) = wait_for_connection(&pending) {
                eprintln!("error: accept named pipe connection: {error}");
                return;
            }
            // Create the next listening instance before handing this one off, so a
            // client that connects again right after a response finds a listener.
            let next = match create_instance(&path, false) {
                Ok(handle) => handle,
                Err(error) => {
                    eprintln!("error: create named pipe instance: {error}");
                    return;
                }
            };
            if sender.send(PipeStream::new(pending)).is_err() {
                return;
            }
            pending = next;
        }
    }
}

#[cfg(unix)]
pub(crate) use unix::serve;

#[cfg(windows)]
pub(crate) use windows::serve;

#[cfg(not(any(unix, windows)))]
pub(crate) fn serve(
    _args: crate::ServeArgs,
    _model_options: &crate::ModelOptions,
) -> Result<(), crate::CliError> {
    Err(crate::CliError::usage(
        "otolith serve requires a Unix or Windows platform",
    ))
}
