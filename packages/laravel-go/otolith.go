// Package otolith adds speech-to-text to Laravel for Go applications.
//
// List it in bootstrap/app.go:
//
//	laravel.Options{
//		Packages: []laravel.Package{otolith.New()},
//	}
//
// Then transcribe from a handler or job:
//
//	transcript, err := otolith.From(r).File(path).Language("en").Transcribe(r)
//
// OTOLITH_DRIVER selects who transcribes: "local" (the default, a shared
// otolith serve process, so nothing leaves the server), "ai:<provider>" for an
// online provider of Laravel's AI SDK, or a name registered with [For].
package otolith

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	laravel "go.laravel.com"
)

// Word is a recognized word with times in seconds. Join means that no space
// separates it from the previous word.
type Word struct {
	Text  string  `json:"text"`
	Start float64 `json:"start"`
	End   float64 `json:"end"`
	Join  bool    `json:"join"`
}

// Transcript is a finished transcription. Words, SRT and VTT are empty when
// the driver returns no word timestamps.
type Transcript struct {
	Language string `json:"language"`
	Text     string `json:"text"`
	Words    []Word `json:"words"`
	SRT      string `json:"srt"`
	VTT      string `json:"vtt"`
}

// Request is what a [Driver] transcribes.
type Request struct {
	// Path is the absolute path of the audio file.
	Path string
	// Language is the spoken language, or empty when unknown.
	Language string
	// Vocabulary lists phrases to favor, where the driver supports it.
	Vocabulary []string
}

// Driver turns an audio file into a [Transcript]: a local model, an online API
// or your own service. It must be safe for concurrent use.
type Driver interface {
	Transcribe(ctx context.Context, req Request) (*Transcript, error)
}

// Drivers holds the custom drivers of an application.
type Drivers struct {
	custom map[string]Driver
}

// Extend registers driver under name, replacing any driver with that name,
// including "local".
func (d *Drivers) Extend(name string, driver Driver) *Drivers {
	if d.custom == nil {
		d.custom = map[string]Driver{}
	}
	d.custom[name] = driver
	return d
}

// For returns the application's [Drivers] while packages register. Call it
// from a package's Register method or from laravel.Options.Register.
func For(app *laravel.Registrar) *Drivers {
	return laravel.Builder[Drivers](app)
}

// Config is the package's settings.
type Config struct {
	// Driver is the default driver, from OTOLITH_DRIVER. Defaults to "local".
	Driver string
	// Language is the default spoken language, from OTOLITH_LANGUAGE. When it
	// is empty, the driver decides.
	Language string
	// Socket is the otolith serve socket or Windows named pipe, from OTOLITH_SOCKET. Defaults to the
	// path that otolith serve picks for the same user.
	Socket string
	// MaxFileBytes is the largest accepted audio file for every driver, from
	// OTOLITH_MAX_FILE_BYTES. Defaults to 100 MiB.
	MaxFileBytes int
	// Timeout limits one transcription, from OTOLITH_TIMEOUT in seconds.
	// Defaults to 330 seconds, just over the server's own job timeout.
	Timeout time.Duration
}

// Otolith is the installed package and its transcription service.
type Otolith struct {
	configure []func(cfg *Config)
}

// service is registered per application, because Laravel may call Register
// more than once on one Otolith value.
type service struct {
	cfg     Config
	drivers *Drivers
}

// New returns the package. Each configure function changes the settings read
// from the environment.
func New(configure ...func(cfg *Config)) *Otolith {
	return &Otolith{configure: configure}
}

// Register installs the package in an application.
func (o *Otolith) Register(app *laravel.Registrar) error {
	env := app.Env()
	cfg := Config{
		Driver:       env.String("OTOLITH_DRIVER", "local"),
		Language:     env.String("OTOLITH_LANGUAGE"),
		Socket:       env.String("OTOLITH_SOCKET"),
		MaxFileBytes: env.Int("OTOLITH_MAX_FILE_BYTES", 100<<20),
		Timeout:      time.Duration(env.Int("OTOLITH_TIMEOUT", 330)) * time.Second,
	}
	for _, change := range o.configure {
		change(&cfg)
	}
	if cfg.MaxFileBytes < 1 {
		return errors.New("otolith: OTOLITH_MAX_FILE_BYTES must be at least 1")
	}
	if cfg.Timeout <= 0 {
		return errors.New("otolith: OTOLITH_TIMEOUT must be at least 1")
	}
	if cfg.Socket == "" {
		cfg.Socket = defaultSocket(env)
	}
	app.Services(&service{cfg: cfg, drivers: For(app)})
	return nil
}

// Service starts transcriptions. Get it with [From].
type Service struct{ *service }

// From returns the transcription service of ctx's application. It panics when
// the application does not list the package.
func From(ctx context.Context) Service {
	return Service{laravel.ServicesOf[*service](ctx)}
}

// Driver finds a driver by name.
func (s Service) Driver(name string) (Driver, error) {
	if driver := s.drivers.custom[name]; driver != nil {
		return driver, nil
	}
	if name == "local" {
		return ServerDriver{Socket: s.cfg.Socket}, nil
	}
	if provider, ok := strings.CutPrefix(name, "ai:"); ok && provider != "" {
		return AIDriver{Provider: provider}, nil
	}
	return nil, fmt.Errorf("otolith: the driver %q is not registered", name)
}

// File starts a transcription of the audio file at path.
func (s Service) File(path string) *Pending {
	return &Pending{service: s, driver: s.cfg.Driver, req: Request{Path: path, Language: s.cfg.Language}}
}

// Pending is a transcription being configured. Nothing runs until
// [Pending.Transcribe].
type Pending struct {
	service Service
	driver  string
	req     Request
}

// Language sets the spoken language.
func (p *Pending) Language(code string) *Pending {
	p.req.Language = code
	return p
}

// Driver uses another driver for this file. Online drivers upload the audio.
func (p *Pending) Driver(name string) *Pending {
	p.driver = name
	return p
}

// Vocabulary favors these phrases, where the driver supports it.
func (p *Pending) Vocabulary(phrases ...string) *Pending {
	p.req.Vocabulary = phrases
	return p
}

// Transcribe runs the transcription.
func (p *Pending) Transcribe(ctx context.Context) (*Transcript, error) {
	driver, err := p.service.Driver(p.driver)
	if err != nil {
		return nil, err
	}
	req := p.req
	if req.Path, err = filepath.Abs(req.Path); err != nil {
		return nil, fmt.Errorf("otolith: %w", err)
	}
	info, err := os.Stat(req.Path)
	if err != nil {
		return nil, fmt.Errorf("otolith: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, &Error{Kind: "audio", Message: "the audio path is not a regular file"}
	}
	if limit := int64(p.service.cfg.MaxFileBytes); info.Size() > limit {
		return nil, &Error{Kind: "limit", Message: fmt.Sprintf("the audio file is %d bytes; the limit is %d bytes", info.Size(), limit)}
	}
	ctx, cancel := context.WithTimeout(ctx, p.service.cfg.Timeout)
	defer cancel()
	return driver.Transcribe(ctx, req)
}

// Error is a transcription failure. Kind is one of the otolith serve kinds:
// usage, audio, language, model, limit, timeout, io or internal.
type Error struct {
	Kind    string `json:"kind"`
	Message string `json:"message"`
}

func (e *Error) Error() string {
	return "otolith: " + e.Kind + ": " + e.Message
}
