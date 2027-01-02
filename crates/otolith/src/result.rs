use crate::subtitles;

/// A recognized word with start and end times in seconds from the start of the
/// audio. `join` means the word has no space before it (for example Chinese
/// characters, Khmer syllables or punctuation attached to the previous word).
#[derive(Clone, Debug, PartialEq)]
pub struct Word {
    pub text: String,
    pub start: f32,
    pub end: f32,
    pub join: bool,
}

/// A paragraph of the transcript and the time span of its words.
#[derive(Clone, Debug, PartialEq)]
pub struct Paragraph {
    pub text: String,
    pub start: f32,
    pub end: f32,
}

/// A finished transcription result.
#[derive(Clone, Debug, PartialEq)]
pub struct Transcript {
    language: Option<String>,
    text: String,
    words: Vec<Word>,
    paragraphs: Vec<Paragraph>,
}

impl Transcript {
    /// Build a transcript from recognized words. Words with text `"\n"` or
    /// `"\n\n"` are treated as paragraph formatting markers, not spoken words.
    pub fn new(words: impl IntoIterator<Item = Word>) -> Self {
        let mut clean_words = Vec::new();
        let mut paragraphs = Vec::new();
        let mut paragraph_text = String::new();
        let mut paragraph_start = None;
        let mut paragraph_end = 0.0f32;
        let mut after_break = false;

        for word in words {
            match word.text.as_str() {
                "\n\n" => flush_paragraph(
                    &mut paragraphs,
                    &mut paragraph_text,
                    &mut paragraph_start,
                    &mut paragraph_end,
                ),
                "\n" => {
                    if paragraph_start.is_some() {
                        paragraph_text.push('\n');
                        after_break = true;
                    }
                }
                "" => {}
                _ => {
                    if paragraph_start.is_none() {
                        paragraph_start = Some(word.start);
                        paragraph_end = word.end;
                    } else {
                        if !word.join && !after_break {
                            paragraph_text.push(' ');
                        }
                        paragraph_end = paragraph_end.max(word.end);
                    }
                    paragraph_text.push_str(&word.text);
                    after_break = false;
                    clean_words.push(word);
                }
            }
        }
        flush_paragraph(
            &mut paragraphs,
            &mut paragraph_text,
            &mut paragraph_start,
            &mut paragraph_end,
        );

        let text = paragraphs
            .iter()
            .map(|paragraph| paragraph.text.as_str())
            .collect::<Vec<_>>()
            .join("\n\n");

        Self {
            language: None,
            text,
            words: clean_words,
            paragraphs,
        }
    }

    /// Build a transcript from plain text, for services that return no word
    /// timestamps. Words and paragraphs are empty, so subtitles are too.
    pub fn from_text(text: impl Into<String>) -> Self {
        Self {
            language: None,
            text: text.into(),
            words: Vec::new(),
            paragraphs: Vec::new(),
        }
    }

    /// Attach the language code used for this transcript.
    pub fn with_language(mut self, language: impl Into<String>) -> Self {
        self.language = Some(language.into());
        self
    }

    /// The language code of the model that produced the transcript.
    pub fn language(&self) -> Option<&str> {
        self.language.as_deref()
    }

    /// The full transcript text with paragraphs separated by blank lines.
    pub fn text(&self) -> &str {
        &self.text
    }

    /// The recognized words in order, without paragraph markers.
    pub fn words(&self) -> &[Word] {
        &self.words
    }

    /// The transcript split into paragraphs.
    pub fn paragraphs(&self) -> &[Paragraph] {
        &self.paragraphs
    }

    /// Render the transcript as SubRip (SRT) subtitles.
    pub fn to_srt(&self) -> String {
        subtitles::srt(&self.words)
    }

    /// Render the transcript as WebVTT subtitles.
    pub fn to_vtt(&self) -> String {
        subtitles::vtt(&self.words)
    }
}

fn flush_paragraph(
    paragraphs: &mut Vec<Paragraph>,
    text: &mut String,
    start: &mut Option<f32>,
    end: &mut f32,
) {
    if let Some(start) = start.take() {
        let text = text.trim_end_matches('\n');
        if !text.is_empty() {
            paragraphs.push(Paragraph {
                text: text.to_string(),
                start,
                end: *end,
            });
        }
    }
    text.clear();
    *end = 0.0;
}
