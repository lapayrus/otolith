use crate::result::Word;

const MAX_LINE_CHARS: usize = 42;
const MAX_CUE_CHARS: usize = MAX_LINE_CHARS * 2;
const MAX_CUE_SECONDS: f32 = 6.0;
const PAUSE_SECONDS: f32 = 0.8;

struct Cue {
    start_ms: u64,
    end_ms: u64,
    lines: Vec<String>,
}

pub(crate) fn srt(words: &[Word]) -> String {
    let mut out = String::new();
    for (index, cue) in cues(words).iter().enumerate() {
        out.push_str(&format!(
            "{}\n{} --> {}\n{}\n\n",
            index + 1,
            timestamp(cue.start_ms, ','),
            timestamp(cue.end_ms, ','),
            cue.lines.join("\n"),
        ));
    }
    out
}

pub(crate) fn vtt(words: &[Word]) -> String {
    let mut out = String::from("WEBVTT\n\n");
    for cue in cues(words) {
        out.push_str(&format!(
            "{} --> {}\n{}\n\n",
            timestamp(cue.start_ms, '.'),
            timestamp(cue.end_ms, '.'),
            cue.lines.join("\n"),
        ));
    }
    out
}

fn cues(words: &[Word]) -> Vec<Cue> {
    let mut cues = Vec::new();
    let mut start = 0usize;
    while start < words.len() {
        let mut end = start;
        let mut chars = 0usize;
        while end < words.len() {
            let word = &words[end];
            if end > start {
                let previous = &words[end - 1];
                if word.start - previous.end > PAUSE_SECONDS
                    || word.end - words[start].start > MAX_CUE_SECONDS
                {
                    break;
                }
                let extra = word.text.chars().count() + usize::from(!word.join);
                if chars + extra > MAX_CUE_CHARS {
                    break;
                }
            }
            chars += word.text.chars().count() + usize::from(end > start && !word.join);
            end += 1;
            if is_sentence_end(&word.text) {
                break;
            }
        }

        let slice = &words[start..end];
        let start_ms = millis(slice[0].start);
        let end_ms = millis(slice[slice.len() - 1].end).max(start_ms + 1);
        cues.push(Cue {
            start_ms,
            end_ms,
            lines: wrap(slice),
        });
        start = end;
    }
    cues
}

fn wrap(words: &[Word]) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut line = String::new();
    let mut line_chars = 0usize;
    for word in words {
        let text = word.text.trim();
        if text.is_empty() {
            continue;
        }
        let joined = word.join || line.is_empty();
        let chars = text.chars().count() + usize::from(!joined);
        if !line.is_empty() && line_chars + chars > MAX_LINE_CHARS {
            lines.push(std::mem::take(&mut line));
            line.push_str(text);
            line_chars = text.chars().count();
        } else {
            if !joined {
                line.push(' ');
                line_chars += 1;
            }
            line.push_str(text);
            line_chars += text.chars().count();
        }
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines
}

fn is_sentence_end(text: &str) -> bool {
    let trimmed = text
        .trim()
        .trim_end_matches(['"', '\'', '»', '”', '’', ')', ']']);
    trimmed.chars().last().is_some_and(|c| {
        matches!(
            c,
            '.' | '?'
                | '!'
                | '…'
                | '؟'
                | '۔'
                | '।'
                | '॥'
                | '។'
                | '៕'
                | '။'
                | '።'
                | '։'
                | '།'
                | '。'
                | '？'
                | '！'
        )
    })
}

fn millis(seconds: f32) -> u64 {
    if seconds.is_finite() {
        (seconds.max(0.0) as f64 * 1000.0).round() as u64
    } else {
        0
    }
}

fn timestamp(ms: u64, separator: char) -> String {
    let hours = ms / 3_600_000;
    let minutes = ms % 3_600_000 / 60_000;
    let seconds = ms % 60_000 / 1000;
    let millis = ms % 1000;
    format!("{hours:02}:{minutes:02}:{seconds:02}{separator}{millis:03}")
}
