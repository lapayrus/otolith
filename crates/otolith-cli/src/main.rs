use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Args, Parser, Subcommand, ValueEnum};
use otolith::{
    Engine, Error, ModelCatalog, ModelManager, ModelSource, Options, Transcript, decode_bytes,
    decode_file,
};

mod serve;

const EXIT_IO: u8 = 1;
const EXIT_USAGE: u8 = 2;
const EXIT_AUDIO: u8 = 3;
const EXIT_MODEL: u8 = 4;
const EXIT_LANGUAGE: u8 = 5;
const MAX_BEAM: usize = 32;

#[derive(Parser)]
#[command(name = "otolith", version, about = "Private speech-to-text")]
struct Cli {
    /// Model cache directory (default: OTOLITH_MODEL_DIR or ~/.cache/otolith/models)
    #[arg(long, global = true, value_name = "DIR")]
    model_dir: Option<PathBuf>,
    /// Read model archives from a self-hosted HTTP(S) mirror
    #[arg(long, global = true, value_name = "URL", conflicts_with = "source_dir")]
    mirror: Option<String>,
    /// Read pinned model archives from a local directory
    #[arg(long, global = true, value_name = "DIR")]
    source_dir: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Transcribe an audio file or standard input
    Transcribe(TranscribeArgs),
    /// Inspect and fetch pinned models
    Models(ModelsArgs),
    /// Serve a shared local transcription process over a private Unix socket or Windows named pipe
    Serve(ServeArgs),
}

#[derive(Args)]
struct TranscribeArgs {
    /// Audio file path, or `-` for standard input
    #[arg(value_name = "INPUT")]
    input: String,
    /// Language code; selects its model and forces transcription language
    #[arg(long, short, value_name = "CODE")]
    language: Option<String>,
    /// Model asset name; omit --language to detect among its languages
    #[arg(long, value_name = "NAME")]
    model: Option<String>,
    /// Output format
    #[arg(long, short, value_enum, default_value = "text")]
    format: OutputFormat,
    /// Custom vocabulary phrase; repeat for several phrases
    #[arg(long = "vocabulary", value_name = "PHRASE")]
    vocabulary: Vec<String>,
    /// Beam width; 1 is greedy and fastest
    #[arg(long, value_name = "N")]
    beam: Option<usize>,
    /// Number of decoding threads
    #[arg(long, value_name = "N")]
    threads: Option<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
enum OutputFormat {
    Text,
    Srt,
    Vtt,
    Words,
}

#[derive(Args)]
struct ServeArgs {
    /// Local socket path (Windows: \\.\pipe\name); default: OTOLITH_SOCKET, $XDG_RUNTIME_DIR/otolith.sock, ~/.cache/otolith/otolith.sock or \\.\pipe\otolith-<user>
    #[arg(long, value_name = "PATH")]
    socket: Option<PathBuf>,
    /// Language code; selects its model and forces transcription language
    #[arg(long, short, value_name = "CODE")]
    language: Option<String>,
    /// Model asset name; omit --language to detect among its languages
    #[arg(long, value_name = "NAME")]
    model: Option<String>,
    /// Exit after this many seconds without a job; 0 disables idle exit
    #[arg(long, value_name = "SECONDS", default_value_t = 60)]
    idle_timeout: u64,
    /// Maximum concurrent transcription jobs
    #[arg(long, value_name = "N", default_value_t = 2)]
    max_jobs: usize,
    /// Maximum input file size in bytes
    #[arg(long, value_name = "BYTES", default_value_t = 104_857_600)]
    max_file_bytes: u64,
    /// Maximum decoded audio duration in seconds
    #[arg(long, value_name = "SECONDS", default_value_t = 3_600)]
    max_duration: u64,
    /// Time limit for one request in seconds
    #[arg(long, value_name = "SECONDS", default_value_t = 300)]
    job_timeout: u64,
    /// Number of decoding threads
    #[arg(long, value_name = "N")]
    threads: Option<usize>,
}

#[derive(Args)]
struct ModelsArgs {
    #[command(subcommand)]
    command: ModelsCommand,
}

#[derive(Subcommand)]
enum ModelsCommand {
    /// List languages and pinned model assets from models.json
    List,
    /// Cache and verify models for the given languages
    Fetch(FetchArgs),
}

#[derive(Args)]
struct FetchArgs {
    /// Language codes to cache (for example en, hi, zh)
    #[arg(value_name = "LANGUAGE", required = true, num_args = 1..)]
    languages: Vec<String>,
}

struct ModelOptions {
    model_dir: Option<PathBuf>,
    mirror: Option<String>,
    source_dir: Option<PathBuf>,
}

#[derive(Debug)]
struct CliError {
    code: u8,
    message: String,
}

impl CliError {
    fn new(code: u8, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn usage(message: impl Into<String>) -> Self {
        Self::new(EXIT_USAGE, message)
    }

    fn io(context: &str, error: io::Error) -> Self {
        Self::new(EXIT_IO, format!("{context}: {error}"))
    }
}

impl From<Error> for CliError {
    fn from(error: Error) -> Self {
        let code = match &error {
            Error::Audio(_) | Error::Limit(_) => EXIT_AUDIO,
            Error::Model(_) => EXIT_MODEL,
            Error::Language(_) => EXIT_LANGUAGE,
        };
        Self::new(code, error.to_string())
    }
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {}", error.message);
            ExitCode::from(error.code)
        }
    }
}

fn run(cli: Cli) -> Result<(), CliError> {
    let model_options = ModelOptions {
        model_dir: cli.model_dir,
        mirror: cli.mirror,
        source_dir: cli.source_dir,
    };
    match cli.command {
        Command::Transcribe(args) => transcribe(args, &model_options),
        Command::Models(args) => match args.command {
            ModelsCommand::List => models_list(),
            ModelsCommand::Fetch(args) => models_fetch(args.languages, &model_options),
        },
        Command::Serve(args) => serve::serve(args, &model_options),
    }
}

fn transcribe(args: TranscribeArgs, model_options: &ModelOptions) -> Result<(), CliError> {
    let TranscribeArgs {
        input,
        language,
        model,
        format,
        vocabulary,
        beam,
        threads,
    } = args;
    if language.is_none() && model.is_none() {
        return Err(CliError::usage(
            "specify --language <CODE> or --model <NAME>",
        ));
    }
    if beam == Some(0) {
        return Err(CliError::usage("--beam must be at least 1"));
    }
    if beam.is_some_and(|beam| beam > MAX_BEAM) {
        return Err(CliError::usage(format!(
            "--beam must be at most {MAX_BEAM}"
        )));
    }
    if threads == Some(0) {
        return Err(CliError::usage("--threads must be at least 1"));
    }

    let manager = model_manager(model_options)?;
    validate_target(&manager, language.as_deref(), model.as_deref())?;

    let pcm = read_audio(&input)?;
    let paths = match (&language, &model) {
        (Some(code), None) => manager.engine_paths(code)?,
        (None, Some(name)) | (Some(_), Some(name)) => manager.engine_paths_for_asset(name)?,
        (None, None) => unreachable!("target checked above"),
    };

    let mut engine = Engine::from_files(paths)?;
    if let Some(threads) = threads {
        engine.set_threads(threads);
    }
    let mut options = Options::default();
    if let Some(code) = &language {
        options = options.language(code);
    }
    if let Some(beam) = beam {
        options = options.beam(beam);
    }
    if !vocabulary.is_empty() {
        options = options.vocabulary(vocabulary);
    }
    let transcript = engine.transcribe(&pcm, &options)?;
    let output = render(format, &transcript)?;
    write_stdout(&output)
}

fn validate_target(
    manager: &ModelManager,
    language: Option<&str>,
    model: Option<&str>,
) -> Result<(), CliError> {
    match (language, model) {
        (Some(code), None) => {
            manager.catalog().asset_for_language(code)?;
        }
        (None, Some(name)) => {
            manager.catalog().asset(name)?;
        }
        (Some(code), Some(name)) => {
            let by_language = manager.catalog().asset_for_language(code)?;
            let by_model = manager.catalog().asset(name)?;
            if by_language.file != by_model.file && !by_model.supports_language(code) {
                return Err(CliError::new(
                    EXIT_LANGUAGE,
                    format!("language {code:?} is not covered by model {name:?}"),
                ));
            }
        }
        (None, None) => unreachable!("target checked above"),
    }
    if let Some(code) = language {
        let languages = selected_languages(manager, language, model)?;
        if resolve_language(&languages, code).is_none() {
            return Err(CliError::new(
                EXIT_LANGUAGE,
                format!("language {code:?} is not supported by the selected model"),
            ));
        }
    }
    Ok(())
}

pub(crate) fn selected_languages(
    manager: &ModelManager,
    language: Option<&str>,
    model: Option<&str>,
) -> Result<Vec<String>, CliError> {
    match (language, model) {
        (_, Some(name)) => Ok(manager.catalog().asset(name)?.languages.clone()),
        (Some(code), None) => Ok(manager
            .catalog()
            .asset_for_language(code)?
            .languages
            .clone()),
        (None, None) => unreachable!("target checked above"),
    }
}

// Mirrors the engine's one-language rule: exact match first, case and `-`/`_`
// insensitive, then a plain base code resolves to the first matching variant.
pub(crate) fn resolve_language<'a>(languages: &'a [String], code: &str) -> Option<&'a str> {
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

fn read_audio(input: &str) -> Result<Vec<f32>, CliError> {
    if input == "-" {
        let mut bytes = Vec::new();
        let mut stdin = io::stdin().lock();
        stdin
            .read_to_end(&mut bytes)
            .map_err(|error| CliError::io("read standard input", error))?;
        Ok(decode_bytes(&bytes)?)
    } else {
        Ok(decode_file(input)?)
    }
}

fn render(format: OutputFormat, transcript: &Transcript) -> Result<String, CliError> {
    match format {
        OutputFormat::Text => Ok(format!("{}\n", transcript.text())),
        OutputFormat::Srt => Ok(transcript.to_srt()),
        OutputFormat::Vtt => Ok(transcript.to_vtt()),
        OutputFormat::Words => {
            let words: Vec<_> = transcript
                .words()
                .iter()
                .map(|word| {
                    serde_json::json!({
                        "text": &word.text,
                        "start": word.start,
                        "end": word.end,
                        "join": word.join,
                    })
                })
                .collect();
            let value = serde_json::json!({
                "language": transcript.language(),
                "words": words,
            });
            let json = serde_json::to_string(&value)
                .map_err(|error| CliError::new(EXIT_IO, format!("serialize words: {error}")))?;
            Ok(format!("{json}\n"))
        }
    }
}

fn write_stdout(text: &str) -> Result<(), CliError> {
    let mut stdout = io::stdout().lock();
    stdout
        .write_all(text.as_bytes())
        .map_err(|error| CliError::io("write standard output", error))?;
    stdout
        .flush()
        .map_err(|error| CliError::io("flush standard output", error))
}

fn model_manager(options: &ModelOptions) -> Result<ModelManager, CliError> {
    let cache_dir = match &options.model_dir {
        Some(dir) => dir.clone(),
        None => default_cache_dir()?,
    };
    if cache_dir.as_os_str().is_empty() {
        return Err(CliError::usage("model cache directory is empty"));
    }
    let mut manager = ModelManager::new(cache_dir)?;
    if let Some(url) = &options.mirror {
        manager = manager.with_source(ModelSource::Mirror(url.clone()))?;
    } else if let Some(dir) = &options.source_dir {
        manager = manager.with_source(ModelSource::Directory(dir.clone()))?;
    }
    Ok(manager)
}

fn default_cache_dir() -> Result<PathBuf, CliError> {
    if let Some(dir) = std::env::var_os("OTOLITH_MODEL_DIR").filter(|dir| !dir.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    let home = std::env::var_os("HOME")
        .filter(|dir| !dir.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|dir| !dir.is_empty()));
    let Some(home) = home else {
        return Err(CliError::new(
            EXIT_MODEL,
            "cannot determine model cache directory; use --model-dir or OTOLITH_MODEL_DIR",
        ));
    };
    Ok(PathBuf::from(home).join(".cache/otolith/models"))
}

fn models_list() -> Result<(), CliError> {
    let catalog = ModelCatalog::builtin()?;
    let mut out = String::new();
    out.push_str(&format!(
        "source\t{}\nrevision\t{}\nlanguages\t{}\nassets\t{}\n",
        catalog.source(),
        catalog.revision(),
        catalog.languages().count(),
        catalog.assets().len()
    ));
    out.push_str("language\tfile\n");
    for language in catalog.languages() {
        let asset = catalog.asset_for_language(language)?;
        out.push_str(&format!("{language}\t{}\n", asset.file));
    }
    out.push_str("gzip\tfile\tsize\tsha256\tlanguages\n");
    for asset in catalog.assets().values() {
        out.push_str(&format!(
            "{}\t{}\t{}\t{}\t{}\n",
            asset.gzip,
            asset.file,
            asset.compressed_size,
            asset.sha256,
            asset.languages.join(",")
        ));
    }
    write_stdout(&out)
}

fn models_fetch(languages: Vec<String>, options: &ModelOptions) -> Result<(), CliError> {
    let manager = model_manager(options)?;
    for language in &languages {
        manager.catalog().asset_for_language(language)?;
    }
    let mut out = String::new();
    for language in &languages {
        let paths = manager.engine_paths(language)?;
        out.push_str(&format!("{language}\t{}\n", paths.asr.display()));
    }
    write_stdout(&out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use otolith::Word;

    fn sample_transcript() -> Transcript {
        Transcript::new([
            Word {
                text: "Hello".to_string(),
                start: 0.0,
                end: 0.5,
                join: false,
            },
            Word {
                text: "world.".to_string(),
                start: 0.5,
                end: 1.0,
                join: false,
            },
        ])
        .with_language("en")
    }

    #[test]
    fn renders_text_and_subtitles() {
        let transcript = sample_transcript();
        assert_eq!(
            render(OutputFormat::Text, &transcript).unwrap(),
            "Hello world.\n"
        );
        assert_eq!(
            render(OutputFormat::Srt, &transcript).unwrap(),
            "1\n00:00:00,000 --> 00:00:01,000\nHello world.\n\n"
        );
        assert_eq!(
            render(OutputFormat::Vtt, &transcript).unwrap(),
            "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello world.\n\n"
        );
    }

    #[test]
    fn renders_words_json() {
        let json = render(OutputFormat::Words, &sample_transcript()).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["language"], "en");
        let words = value["words"].as_array().unwrap();
        assert_eq!(words.len(), 2);
        assert_eq!(words[0]["text"], "Hello");
        assert_eq!(words[0]["start"], 0.0);
        assert_eq!(words[0]["end"], 0.5);
        assert_eq!(words[0]["join"], false);
    }

    #[test]
    fn maps_error_variants_to_exit_codes() {
        assert_eq!(CliError::from(Error::Audio(String::new())).code, EXIT_AUDIO);
        assert_eq!(CliError::from(Error::Limit(String::new())).code, EXIT_AUDIO);
        assert_eq!(CliError::from(Error::Model(String::new())).code, EXIT_MODEL);
        assert_eq!(
            CliError::from(Error::Language(String::new())).code,
            EXIT_LANGUAGE
        );
    }
}
