package otolith_test

import (
	"fmt"
	"net"
	"os"
	"strings"
	"testing"

	"github.com/Microsoft/go-winio"
)

func listen(t testing.TB) (string, net.Listener) {
	t.Helper()
	pipe := fmt.Sprintf(`\\.\pipe\otolith-test-%d-%s`, os.Getpid(), strings.ReplaceAll(t.Name(), "/", "-"))
	listener, err := winio.ListenPipe(pipe, nil)
	if err != nil {
		t.Fatal(err)
	}
	return pipe, listener
}
