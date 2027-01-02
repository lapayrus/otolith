package otolith

import (
	"context"
	"net"
	"strings"

	"github.com/Microsoft/go-winio"
	"go.laravel.com/config"
)

// dial opens the pipe without letting the server impersonate this process.
func dial(ctx context.Context, pipe string) (net.Conn, error) {
	return winio.DialPipeContext(ctx, pipe)
}

// defaultSocket mirrors the pipe name that otolith serve picks.
func defaultSocket(env *config.Env) string {
	user := strings.Map(func(r rune) rune {
		switch {
		case 'a' <= r && r <= 'z', 'A' <= r && r <= 'Z', '0' <= r && r <= '9', strings.ContainsRune("-_.", r):
			return r
		}
		return '_'
	}, env.String("USERNAME"))
	return `\\.\pipe\otolith-` + user
}
