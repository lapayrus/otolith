//go:build !windows

package otolith_test

import (
	"net"
	"os"
	"path/filepath"
	"testing"
)

func listen(t testing.TB) (string, net.Listener) {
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
	return socket, listener
}
