package main

import (
  "context"
  "reflect"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/lspserver"
)

// TestRunLSPForwardsExecuteCommandAdvertisementFlags verifies the native
// command passes executeCommand registration controls into the LSP host.
//
// The VS Code extension relies on these flags to suppress wrapper-owned command
// ids and namespace custom plugin commands per project root. Parsing the flags
// in the command is not enough; this pins the handoff into LSPServerOptions.
//
//  1. Give the command a host that captures its options.
//  2. Run runLSP with suppression and prefix flags.
//  3. Assert the captured LSPServerOptions carry the parsed values, the project
//     root and the command's own three streams.
//
// @evidence contracts/testing.md#behavioral-verification runLSP passes the suppress-execute-command-provider and command-prefix flags into the LSPServerOptions given to the LSP host.
// @evidence contracts/testing.md#independent-expectations The expected option values are the literal flag values supplied on the command line.
// @evidence contracts/testing.md#distinguishing-cases Both a suppression flag and a prefix flag are supplied so a handoff that drops either is detected.
// @evidence contracts/testing.md#execution-ownership This Go unit calls runLSP in-process on a command with its own host and streams. Both ambient plugin-manifest transports are cleared with restoring test environment controls, so native source construction has no selected plugin child and the host is not started.
func TestRunLSPForwardsExecuteCommandAdvertisementFlags(t *testing.T) {
  t.Setenv("TTSC_LSP_PLUGINS_FILE", "")
  t.Setenv("TTSC_LSP_PLUGINS_JSON", "")
  var captured lspserver.LSPServerOptions
  c, _, report := newCommand(func(_ context.Context, opts lspserver.LSPServerOptions) error {
    captured = opts
    return nil
  })
  root := t.TempDir()
  if code := c.runLSP([]string{
    "--stdio",
    "--cwd", root,
    "--progress-delay", "3s",
    "--suppress-execute-command-provider",
    "--suppress-execute-command-ids", " ttsc.lint.fixAll, ttsc.format.document ,, ",
    "--execute-command-id-prefix", " ttsc.vscode.root. ",
  }); code != 0 {
    t.Fatalf("expected exit 0, got %d (stderr=%q)", code, report.String())
  }
  if captured.In != c.stdin || captured.Out != c.stdout || captured.Err != c.stderr {
    t.Error("the host does not speak over the command's streams")
  }
  if captured.Cwd != root || captured.ProgressDelay != 3*time.Second {
    t.Errorf("the host serves %q after %s", captured.Cwd, captured.ProgressDelay)
  }

  if !captured.SuppressExecuteCommandProvider {
    t.Fatal("expected SuppressExecuteCommandProvider to be true")
  }
  expectedIDs := []string{"ttsc.lint.fixAll", "ttsc.format.document"}
  if !reflect.DeepEqual(captured.SuppressedExecuteCommandIDs, expectedIDs) {
    t.Fatalf("expected suppressed ids %#v, got %#v", expectedIDs, captured.SuppressedExecuteCommandIDs)
  }
  if captured.ExecuteCommandIDPrefix != "ttsc.vscode.root." {
    t.Fatalf("expected trimmed execute command prefix, got %q", captured.ExecuteCommandIDPrefix)
  }
}
