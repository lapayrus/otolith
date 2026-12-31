#[cfg(unix)]
mod unix {
    use std::fs::{self, File, OpenOptions, Permissions};
    use std::io::{self, BufRead, BufReader, Read, Write};
    use std::os::unix::fs::{
        DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt,
    };
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::sync::mpsc::{self, RecvTimeoutError};
    use std::sync::{Arc, Condvar, Mutex, MutexGuard};
    use std::thread;
    use std::time::{Duration, Instant};

    use otolith::{Engine, Error, Options, SAMPLE_RATE, Transcript, decode_file_with_limit};
    use serde::Deserialize;
    use serde_json::{Value, json};

    use crate::{
        CliError, EXIT_IO, EXIT_LANGUAGE, MAX_BEAM, ModelOptions, ServeArgs, model_manager,
        validate_target,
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
        OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(lock_path)
    }

    pub(crate) fn serve(args: ServeArgs, model_options: &ModelOptions) -> Result<(), CliError> {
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
        let languages = match (&args.language, &args.model) {
            (_, Some(name)) => manager.catalog().asset(name)?.languages.clone(),
            (Some(code), None) => manager
                .catalog()
                .asset_for_language(code)?
                .languages
                .clone(),
            (None, None) => unreachable!("target validated above"),
        };
        if let Some(code) = &args.language
            && resolve_language(&languages, code).is_none()
        {
            return Err(CliError::new(
                EXIT_LANGUAGE,
                format!("language {code:?} is not supported by the selected model"),
            ));
        }
        let socket_path = match args.socket {
            Some(path) => path,
            None => default_socket_path()?,
        };
        let (listener, _socket_guard) = bind_socket(&socket_path)?;

        let context = Arc::new(Context {
            manager,
            language: args.language,
            languages,
            model: args.model,
            threads: args.threads,
            max_file_bytes: args.max_file_bytes,
            max_samples: usize::try_from(args.max_duration.saturating_mul(u64::from(SAMPLE_RATE)))
                .unwrap_or(usize::MAX),
            job_timeout: Duration::from_secs(args.job_timeout),
            engine: Mutex::new(None),
        });
        let state = Arc::new(State::new());
        let idle_timeout = Duration::from_secs(args.idle_timeout);
        eprintln!("otolith serve listening on {}", socket_path.display());
        serve_loop(listener, context, state, idle_timeout, args.max_jobs)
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

    fn bind_socket(path: &Path) -> Result<(UnixListener, SocketGuard), CliError> {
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
        Ok((listener, guard))
    }

    fn serve_loop(
        listener: UnixListener,
        context: Arc<Context>,
        state: Arc<State>,
        idle_timeout: Duration,
        max_jobs: usize,
    ) -> Result<(), CliError> {
        listener
            .set_nonblocking(true)
            .map_err(|error| CliError::io("set socket non-blocking", error))?;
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
                Ok((stream, _)) => {
                    if let Err(error) = stream.set_nonblocking(false) {
                        eprintln!("error: accept connection: {error}");
                        continue;
                    }
                    let slot = state.acquire();
                    let handler_context = Arc::clone(&context);
                    if let Err(error) = thread::Builder::new()
                        .name("otolith-request".into())
                        .spawn(move || handle_connection(stream, handler_context, slot))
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

    fn handle_connection(mut stream: UnixStream, context: Arc<Context>, slot: Slot) {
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

    fn read_request(stream: &mut UnixStream) -> Result<Request, ServeError> {
        let cloned = stream
            .try_clone()
            .map_err(|error| ServeError::Io(format!("clone socket: {error}")))?;
        let mut reader = BufReader::new(cloned).take((MAX_REQUEST_BYTES + 1) as u64);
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

    fn write_response(stream: &mut UnixStream, response: &Value) -> io::Result<()> {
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
        let pcm =
            decode_file_with_limit(&path, context.max_samples).map_err(|error| match error {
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

    // Mirrors the engine's one-language rule: exact match first, case and `-`/`_`
    // insensitive, then a plain base code resolves to the first matching variant.
    fn resolve_language<'a>(languages: &'a [String], code: &str) -> Option<&'a str> {
        let code = code.trim();
        let same = |left: &str, right: &str| {
            left.len() == right.len()
                && left.bytes().zip(right.bytes()).all(|(left, right)| {
                    left.eq_ignore_ascii_case(&right)
                        || (matches!(left, b'-' | b'_') && matches!(right, b'-' | b'_'))
                })
        };
        if let Some(language) = languages.iter().find(|language| same(language, code)) {
            return Some(language);
        }
        languages
            .iter()
            .find(|language| {
                language
                    .split(['-', '_'])
                    .next()
                    .is_some_and(|base| same(base, code))
            })
            .map(String::as_str)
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
}

#[cfg(unix)]
pub(crate) use unix::serve;

#[cfg(not(unix))]
pub(crate) fn serve(
    _args: crate::ServeArgs,
    _model_options: &crate::ModelOptions,
) -> Result<(), crate::CliError> {
    Err(crate::CliError::usage(
        "otolith serve requires a Unix platform",
    ))
}
