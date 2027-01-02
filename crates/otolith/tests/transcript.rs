use otolith::{Engine, EngineFiles, Error, Transcript, Word};

fn word(text: &str, start: f32, end: f32, join: bool) -> Word {
    Word {
        text: text.to_string(),
        start,
        end,
        join,
    }
}

#[test]
fn text_words_and_paragraphs() {
    let transcript = Transcript::new([
        word("Hello", 0.0, 0.5, false),
        word("world.", 0.5, 1.0, false),
        word("\n", 1.0, 1.0, true),
        word("Next", 1.2, 1.5, false),
        word("line.", 1.5, 1.8, false),
        word("\n\n", 1.8, 1.8, true),
        word("Second", 2.0, 2.5, false),
        word("paragraph.", 2.5, 3.0, false),
    ]);
    assert_eq!(
        transcript.text(),
        "Hello world.\nNext line.\n\nSecond paragraph."
    );
    assert_eq!(
        transcript
            .words()
            .iter()
            .map(|word| word.text.as_str())
            .collect::<Vec<_>>(),
        ["Hello", "world.", "Next", "line.", "Second", "paragraph."]
    );
    assert_eq!(transcript.paragraphs().len(), 2);
    assert_eq!(transcript.paragraphs()[0].text, "Hello world.\nNext line.");
    assert_eq!(transcript.paragraphs()[0].start, 0.0);
    assert_eq!(transcript.paragraphs()[0].end, 1.8);
    assert_eq!(transcript.paragraphs()[1].text, "Second paragraph.");
    assert_eq!(transcript.paragraphs()[1].start, 2.0);
    assert_eq!(transcript.paragraphs()[1].end, 3.0);
}

#[test]
fn joined_words_have_no_spaces() {
    let transcript = Transcript::new([
        word("你好", 0.0, 0.4, false),
        word("世界", 0.4, 0.8, true),
        word("。", 0.8, 1.0, true),
    ]);
    assert_eq!(transcript.text(), "你好世界。");
    assert_eq!(transcript.paragraphs()[0].text, "你好世界。");
}

#[test]
fn srt_splits_sentences_and_times_cues() {
    let transcript = Transcript::new([
        word("Hello", 0.0, 0.5, false),
        word("world.", 0.5, 1.0, false),
        word("Next", 1.2, 1.6, false),
        word("sentence.", 1.6, 2.0, false),
    ]);
    assert_eq!(
        transcript.to_srt(),
        "1\n00:00:00,000 --> 00:00:01,000\nHello world.\n\n\
         2\n00:00:01,200 --> 00:00:02,000\nNext sentence.\n\n"
    );
}

#[test]
fn vtt_wraps_lines_and_uses_dot_timestamps() {
    let mut words = vec![
        word("abcdefghij", 3661.007, 3661.5, false),
        word("klmnopqrst", 3661.5, 3662.0, false),
        word("uvwxyzabcd", 3662.0, 3662.5, false),
        word("efghijklmn", 3662.5, 3663.0, false),
        word("opqrstuvwx", 3663.0, 3663.5, false),
    ];
    let transcript = Transcript::new(words.clone());
    assert_eq!(
        transcript.to_vtt(),
        "WEBVTT\n\n01:01:01.007 --> 01:01:03.500\n\
         abcdefghij klmnopqrst uvwxyzabcd\n\
         efghijklmn opqrstuvwx\n\n"
    );

    words.push(word("Pause", 3664.5, 3665.0, false));
    let transcript = Transcript::new(words);
    assert_eq!(transcript.to_srt().matches(" --> ").count(), 2);
    assert!(
        transcript
            .to_srt()
            .contains("01:01:04,500 --> 01:01:05,000\nPause")
    );
}

#[test]
fn cue_never_has_more_than_two_lines() {
    let long = "x".repeat(42);
    let transcript = Transcript::new([
        word("a", 0.0, 0.2, false),
        word(&long, 0.2, 0.4, false),
        word("c", 0.4, 0.6, false),
    ]);
    for subtitles in [transcript.to_srt(), transcript.to_vtt()] {
        for block in subtitles
            .split("\n\n")
            .filter(|block| !block.trim().is_empty())
        {
            let text_lines = block
                .lines()
                .skip_while(|line| !line.contains(" --> "))
                .skip(1)
                .count();
            assert!(text_lines <= 2, "cue has {text_lines} lines: {block}");
        }
    }
    assert_eq!(transcript.to_srt().matches(" --> ").count(), 2);
}

#[test]
fn empty_transcript_renders_valid_headers() {
    let transcript = Transcript::new([]);
    assert_eq!(transcript.text(), "");
    assert!(transcript.words().is_empty());
    assert!(transcript.paragraphs().is_empty());
    assert_eq!(transcript.to_srt(), "");
    assert_eq!(transcript.to_vtt(), "WEBVTT\n\n");
}

#[test]
fn invalid_model_bytes_return_model_error() {
    let error = Engine::from_bytes(EngineFiles::default())
        .err()
        .expect("expected model error");
    assert!(matches!(error, Error::Model(_)));
}

#[test]
fn plain_text_transcript_has_no_timestamps() {
    let transcript = Transcript::from_text("Hello world.").with_language("en");
    assert_eq!(transcript.text(), "Hello world.");
    assert_eq!(transcript.language(), Some("en"));
    assert!(transcript.words().is_empty());
    assert_eq!(transcript.to_srt(), "");
}
