package otolith

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
)

// ServerDriver sends files to a running otolith serve process over its private
// Unix socket. The process reads the file itself, so both must run as the same
// user on the same machine. Windows named pipes are not supported yet.
type ServerDriver struct {
	Socket string
}

// Transcribe implements [Driver].
func (d ServerDriver) Transcribe(ctx context.Context, req Request) (*Transcript, error) {
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", d.Socket)
	if err != nil {
		return nil, fmt.Errorf("otolith: is otolith serve running? %w", err)
	}
	defer conn.Close()
	// Closing the connection unblocks the read when ctx ends.
	defer context.AfterFunc(ctx, func() { conn.Close() })()

	var reply struct {
		Transcript
		OK    bool   `json:"ok"`
		Error *Error `json:"error"`
	}
	err = json.NewEncoder(conn).Encode(struct {
		Path       string   `json:"path"`
		Language   string   `json:"language,omitempty"`
		Vocabulary []string `json:"vocabulary,omitempty"`
	}{req.Path, req.Language, req.Vocabulary})
	if err == nil {
		err = json.NewDecoder(conn).Decode(&reply)
	}
	switch {
	case ctx.Err() != nil:
		return nil, fmt.Errorf("otolith: %w", ctx.Err())
	case err != nil:
		return nil, fmt.Errorf("otolith: talking to otolith serve: %w", err)
	case reply.Error != nil:
		return nil, reply.Error
	case !reply.OK:
		return nil, &Error{Kind: "internal", Message: "otolith serve sent an invalid response"}
	}
	return &reply.Transcript, nil
}

// defaultSocket mirrors the path that otolith serve picks.
func defaultSocket(runtimeDir string) string {
	if runtimeDir != "" {
		return filepath.Join(runtimeDir, "otolith.sock")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".cache", "otolith", "otolith.sock")
}
