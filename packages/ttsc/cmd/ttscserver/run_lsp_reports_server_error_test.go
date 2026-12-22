package main

import (
  "bytes"
  "context"
  "errors"
  "fmt"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/lspserver"
)

// TestRunLSPReportsServerError pins how runLSP reports the end of its host.
//
// An editor restarts a server that exits with an error. A failure must
// therefore carry its text and status 1, while an ordinary end and the
// cancellation of a signal are clean. Actual upstream crashes and native IO
// failures are not exercised here.
//
//  1. Substitute the runLSPServer seam to end as each case says, and run runLSP
//     with --stdio, --cwd and --tsconfig.
//  2. Require the case's status and exactly its text on stderr.
//  3. Require the plugin source to name the project of the same options.
//
// @evidence contracts/testing.md#behavioral-verification runLSP exits with status 1 and prints the host's error text to stderr when the LSP host fails, and is silent with status 0 otherwise. The options of the plugin source are the production ones that startLSP passes on.
// @evidence contracts/testing.md#independent-expectations The statuses, the sentinel text and the project's names are authored.
// @evidence contracts/testing.md#distinguishing-cases A failure, no error, a cancellation and a wrapped cancellation differ. It does not simulate an actual upstream crash or IO fault.
// @evidence contracts/testing.md#execution-ownership This Go unit replaces the owning runLSPServer seam and captures package-owned writers. Restoring empty file/JSON plugin-manifest environment controls isolate source construction before that seam, so no plugin query or host process starts; foreign process methods and streams are unchanged.
func TestRunLSPReportsServerError(t *testing.T) {
  t.Setenv("TTSC_LSP_PLUGINS_FILE", "")
  t.Setenv("TTSC_LSP_PLUGINS_JSON", "")
  prev := runLSPServer
  defer func() { runLSPServer = prev }()
  root := t.TempDir()
  args := []string{"--stdio", "--cwd", root, "--tsconfig", "tsconfig.app.json"}
  for _, c := range []struct {
    name   string
    ending error
    status int
    report string
  }{
    {"failure", errors.New("lsp host blew up"), 1, "ttscserver: lsp host blew up\n"},
    {"end of input", nil, 0, ""},
    {"cancellation", context.Canceled, 0, ""},
    {"wrapped cancellation", fmt.Errorf("proxy: %w", context.Canceled), 0, ""},
  } {
    runLSPServer = func(context.Context, lspserver.LSPServerOptions) error { return c.ending }
    var out, report bytes.Buffer
    withIO(t, &out, &report, nil, func() {
      if status := runLSP(args); status != c.status {
        t.Errorf("%s: exit %d, want %d", c.name, status, c.status)
      }
    })
    if out.Len() != 0 || report.String() != c.report {
      t.Errorf("%s: stdout %q, stderr %q, want only %q", c.name, &out, &report, c.report)
    }
  }

  options, status := parseLSPLaunch(args)
  if status != 0 {
    t.Fatalf("launch options were refused with %d", status)
  }
  source := options.pluginSource(`{"plugins":[]}`)
  if source.Cwd != root || source.Tsconfig != "tsconfig.app.json" || source.ManifestJSON != `{"plugins":[]}` || source.Err != stderr {
    t.Errorf("the plugin source serves %+v", source)
  }
}
