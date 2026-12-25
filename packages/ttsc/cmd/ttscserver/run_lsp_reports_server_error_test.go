package main

import (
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
//  1. Give the command a host that ends as each case says, and run runLSP with
//     --stdio, --cwd and --tsconfig.
//  2. Require the case's status and exactly its text on stderr.
//  3. Require the plugin source to name the project of the same options.
//
// @evidence contracts/testing.md#behavioral-verification runLSP exits with status 1 and prints the host's error text to stderr when the LSP host fails, and is silent with status 0 otherwise. The options of the plugin source are the production ones that startLSP passes on.
// @evidence contracts/testing.md#independent-expectations The statuses, the sentinel text and the project's names are authored.
// @evidence contracts/testing.md#distinguishing-cases A failure, no error, a cancellation and a wrapped cancellation differ. It does not simulate an actual upstream crash or IO fault.
// @evidence contracts/testing.md#execution-ownership This Go unit runs commands with their own host and streams. Restoring empty file/JSON plugin-manifest environment controls isolate source construction before that host, so no plugin query or host process starts.
func TestRunLSPReportsServerError(t *testing.T) {
  t.Setenv("TTSC_LSP_PLUGINS_FILE", "")
  t.Setenv("TTSC_LSP_PLUGINS_JSON", "")
  root := t.TempDir()
  args := []string{"--stdio", "--cwd", root, "--tsconfig", "tsconfig.app.json"}
  for _, test := range []struct {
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
    c, out, report := newCommand(func(context.Context, lspserver.LSPServerOptions) error { return test.ending })
    if status := c.runLSP(args); status != test.status {
      t.Errorf("%s: exit %d, want %d", test.name, status, test.status)
    }
    if out.Len() != 0 || report.String() != test.report {
      t.Errorf("%s: stdout %q, stderr %q, want only %q", test.name, out, report, test.report)
    }
  }

  c, _, _ := newCommand(nil)
  options, status := c.parseLSPLaunch(args)
  if status != 0 {
    t.Fatalf("launch options were refused with %d", status)
  }
  source := c.pluginSource(options, `{"plugins":[]}`)
  if source.Cwd != root || source.Tsconfig != "tsconfig.app.json" || source.ManifestJSON != `{"plugins":[]}` || source.Err != c.stderr {
    t.Errorf("the plugin source serves %+v", source)
  }
}
