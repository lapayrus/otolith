//go:build !windows

package otolith

import (
	"context"
	"net"
	"os"
	"path/filepath"

	"go.laravel.com/config"
)

func dial(ctx context.Context, socket string) (net.Conn, error) {
	return (&net.Dialer{}).DialContext(ctx, "unix", socket)
}

// defaultSocket mirrors the path that otolith serve picks.
func defaultSocket(env *config.Env) string {
	if dir := env.String("XDG_RUNTIME_DIR"); dir != "" {
		return filepath.Join(dir, "otolith.sock")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".cache", "otolith", "otolith.sock")
}
