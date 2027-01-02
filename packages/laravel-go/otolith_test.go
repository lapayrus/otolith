package otolith_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	laravel "go.laravel.com"
	"go.laravel.com/aitest"
	"go.laravel.com/laraveltest"

	otolith "github.com/lapayrus/otolith/packages/laravel-go"
)

const sample = "../../fixtures/audio/sample.wav"

// echo stands in for any model that Otolith does not ship.
type echo struct{}

func (echo) Transcribe(_ context.Context, req otolith.Request) (*otolith.Transcript, error) {
	return &otolith.Transcript{Text: filepath.Base(req.Path) + " " + req.Language}, nil
}

func newApp(t testing.TB, env map[string]string) *laraveltest.Client {
	t.Helper()
	return laraveltest.New(t, laravel.Options{
		Packages: []laravel.Package{otolith.New()},
		Register: func(app *laravel.Registrar) error {
			otolith.For(app).Extend("echo", echo{})
			return nil
		},
	}, laraveltest.Env(env))
}

// serve answers one request like otolith serve and returns what it received.
func serve(t testing.TB, reply string) (string, <-chan map[string]any) {
	t.Helper()
	// Unix socket paths are short; t.TempDir can exceed the limit.
	dir, err := os.MkdirTemp("", "oto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "s")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	requests := make(chan map[string]any, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		line, _ := bufio.NewReader(conn).ReadBytes('\n')
		var request map[string]any
		_ = json.Unmarshal(line, &request)
		requests <- request
		_, _ = conn.Write([]byte(reply + "\n"))
	}()
	return socket, requests
}

func TestTheEnvironmentSelectsACustomDriver(t *testing.T) {
	ctx := newApp(t, map[string]string{"OTOLITH_DRIVER": "echo"}).Context()
	got, err := otolith.From(ctx).File(sample).Language("hi").Transcribe(ctx)
	if err != nil || got.Text != "sample.wav hi" {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestTheLocalDriverSpeaksTheServerProtocol(t *testing.T) {
	socket, requests := serve(t, `{"ok":true,"language":"en","text":"Hi","words":[{"text":"Hi","start":0.5,"end":1,"join":false}],"srt":"s","vtt":"v"}`)
	ctx := newApp(t, map[string]string{"OTOLITH_SOCKET": socket}).Context()
	got, err := otolith.From(ctx).File(sample).Language("en").Vocabulary("Otolith").Transcribe(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got.Text != "Hi" || got.SRT != "s" || len(got.Words) != 1 || got.Words[0].Start != 0.5 {
		t.Fatalf("got %+v", got)
	}
	request := <-requests
	if !filepath.IsAbs(request["path"].(string)) || request["language"] != "en" || len(request["vocabulary"].([]any)) != 1 {
		t.Fatalf("sent %v", request)
	}
}

func TestServerErrorsKeepTheirKind(t *testing.T) {
	socket, _ := serve(t, `{"ok":false,"error":{"kind":"audio","message":"bad file"}}`)
	ctx := newApp(t, map[string]string{"OTOLITH_SOCKET": socket}).Context()
	_, err := otolith.From(ctx).File(sample).Transcribe(ctx)
	if failure, ok := errors.AsType[*otolith.Error](err); !ok || failure.Kind != "audio" {
		t.Fatalf("got %v", err)
	}
}

func TestAMissingServerIsExplained(t *testing.T) {
	ctx := newApp(t, map[string]string{"OTOLITH_SOCKET": "/nonexistent/otolith.sock"}).Context()
	_, err := otolith.From(ctx).File(sample).Transcribe(ctx)
	if err == nil || !strings.Contains(err.Error(), "is otolith serve running?") {
		t.Fatalf("got %v", err)
	}
}

func TestAnAIDriverUsesTheAISDKProvider(t *testing.T) {
	client := newApp(t, map[string]string{"OTOLITH_DRIVER": "ai:openai"})
	fake := aitest.FakeTranscriptions(client).Respond("From the cloud.")
	ctx := client.Context()
	got, err := otolith.From(ctx).File(sample).Language("en").Transcribe(ctx)
	if err != nil || got.Text != "From the cloud." {
		t.Fatalf("got %+v, %v", got, err)
	}
	fake.AssertGenerated(func(req aitest.RecordedTranscription) bool {
		return req.Provider == "openai" && req.Language == "en"
	})
}

func TestUnknownDriversAndLargeFilesAreRefused(t *testing.T) {
	ctx := newApp(t, map[string]string{"OTOLITH_MAX_FILE_BYTES": "10"}).Context()
	if _, err := otolith.From(ctx).Driver("typo"); err == nil {
		t.Fatal("want an error for an unknown driver")
	}
	_, err := otolith.From(ctx).File(sample).Driver("echo").Transcribe(ctx)
	if failure, ok := errors.AsType[*otolith.Error](err); !ok || failure.Kind != "limit" {
		t.Fatalf("got %v", err)
	}
}

// Run against a real server: OTOLITH_TEST_SOCKET=/path/to/otolith.sock go test ./...
func TestARealServer(t *testing.T) {
	socket := os.Getenv("OTOLITH_TEST_SOCKET")
	if socket == "" {
		t.Skip("OTOLITH_TEST_SOCKET is not set")
	}
	list, err := os.ReadFile("../../fixtures/fleurs/en.tsv")
	if err != nil {
		t.Fatal(err)
	}
	clip, _, _ := strings.Cut(string(list), "\t")
	ctx := newApp(t, map[string]string{"OTOLITH_SOCKET": socket}).Context()
	got, err := otolith.From(ctx).File(filepath.Join("../../fixtures/fleurs/en", clip)).Language("en").Transcribe(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.ToLower(got.Text), "beer") || len(got.Words) == 0 {
		t.Fatalf("got %+v", got)
	}
}
