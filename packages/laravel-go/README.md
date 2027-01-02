# Otolith for Laravel Go

Speech-to-text for [Laravel for Go](https://laravel.com/go). Needs Go 1.27 and `go.laravel.com` v0.7. No CGO.

```shell
go get github.com/lapayrus/otolith/packages/laravel-go
```

List it in `bootstrap/app.go`:

```go
Packages: []laravel.Package{otolith.New()},
```

Transcribe from a handler or job:

```go
transcript, err := otolith.From(r).File(path).Language("en").Transcribe(r)
// transcript.Text, .Words, .SRT, .VTT
```

## Drivers

`OTOLITH_DRIVER` sets the default. `.Driver("name")` changes it for one file.

| Driver | Runs | Word timestamps |
| --- | --- | --- |
| `local` (default) | Offline, in an `otolith serve` process on the same machine | Yes |
| `ai:<provider>`, such as `ai:openai` | Online, through Laravel's AI SDK | No, text only |
| Any name you register | Your code | Up to you |

Online drivers upload the audio to that provider. Otolith never switches to one by itself. Their keys and models are the AI SDK's own settings, such as `OPENAI_API_KEY`.

For `local`, keep the server running as the same user, for example with systemd:

```shell
otolith serve --language en --idle-timeout 0
```

One server loads one model. The package does not start the server. On Windows it uses the server's named pipe.

To add another model or service, implement `otolith.Driver` and register it:

```go
Register: func(app *laravel.Registrar) error {
	otolith.For(app).Extend("whisper", whisper.New())
	return nil
},
```

A package does the same in its `Register` method.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `OTOLITH_DRIVER` | `local` | Default driver; an unknown name fails on first use |
| `OTOLITH_LANGUAGE` | none | Default spoken language; when unset, the driver decides |
| `OTOLITH_SOCKET` | same path as `otolith serve` | Server socket or named pipe (`local`) |
| `OTOLITH_TIMEOUT` | `330` | Seconds allowed for one transcription |
| `OTOLITH_MAX_FILE_BYTES` | `104857600` | Largest file, for every driver |

## Tests

```shell
go test ./...
OTOLITH_TEST_SOCKET=/path/to/otolith.sock go test -count=1 ./...   # with otolith serve --language en
```
