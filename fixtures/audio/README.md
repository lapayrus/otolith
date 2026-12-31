# Audio decoding fixtures

`sample.*` are derived from the English FLEURS clip
`../fleurs/en/12952903060751652532.wav` (CC-BY 4.0), trimmed to 1.5 s,
converted to stereo 44.1 kHz PCM16 (`sample.wav`), and encoded with ffmpeg:

- `sample.mp3`: MP3 (libmp3lame 96 kbps)
- `sample.m4a`: AAC-LC (ffmpeg aac 96 kbps)
- `sample.flac`: FLAC
- `sample.ogg`: Vorbis (libvorbis q4)
- `sample.opus`: Ogg Opus (libopus 64 kbps)
- `sample.webm`: WebM Opus (libopus 64 kbps)
- `sample.mp4`: Opus in MP4 (libopus 64 kbps)
- `sample-fragmented.mp4`: fragmented MP4 Opus (`empty_moov+frag_keyframe`, movie duration 0)
- `sample-multitrack.mp4`: 3 s video track plus 1.5 s Opus audio track
- `sample-no-duration.webm`: live WebM Opus without `Duration` or `DefaultDuration`, so packets carry no duration
- `sample.wma`: WMA v2 (ffmpeg wmav2 96 kbps), used by the ffmpeg fallback test

Used by `crates/otolith/tests/decode.rs`.
