package main

import (
  "bytes"
  "context"
  "os"
  "os/signal"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/internal/lspserver"
)

// newCommand returns a command whose input has ended, with the buffers it
// writes to. It reads the folder and the signals of the process as main does,
// and `host` takes the place of the server.
func newCommand(host func(context.Context, lspserver.LSPServerOptions) error) (c command, out, report *bytes.Buffer) {
  out, report = &bytes.Buffer{}, &bytes.Buffer{}
  return command{
    stdin:         strings.NewReader(""),
    stdout:        out,
    stderr:        report,
    getwd:         os.Getwd,
    notifyContext: signal.NotifyContext,
    runLSPServer:  host,
  }, out, report
}
