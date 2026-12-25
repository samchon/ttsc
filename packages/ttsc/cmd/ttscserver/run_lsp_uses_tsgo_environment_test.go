package main

import (
  "context"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/lspserver"
)

// TestRunLSPUsesTsgoEnvironment verifies TTSC_TSGO_BINARY feeds the native host
// when no --tsgo flag is present.
//
// The JavaScript launcher passes its selected upstream binary through this
// environment variable. This unit treats the sentinel as opaque option data;
// executable discovery, existence and child execution are not tested.
//
// 1. Set TTSC_TSGO_BINARY to a sentinel path.
// 2. Give the command a host that captures its options.
// 3. Assert TsgoBinary is populated from the environment.
//
// @evidence contracts/testing.md#behavioral-verification runLSP fills LSPServerOptions.TsgoBinary from TTSC_TSGO_BINARY when no --tsgo flag is given.
// @evidence contracts/testing.md#independent-expectations The expected path is the literal sentinel set in the environment.
// @evidence contracts/testing.md#distinguishing-cases The environment fallback contrasts with the explicit flag covered by its sibling test.
// @evidence contracts/testing.md#execution-ownership This Go unit restores its authored environment sentinel and runs a command with its own host and streams. Both plugin-manifest environment transports are cleared before source construction, so no plugin query or host process starts.
func TestRunLSPUsesTsgoEnvironment(t *testing.T) {
  const expected = "/tmp/tsgo-env-binary"
  t.Setenv("TTSC_TSGO_BINARY", expected)
  t.Setenv("TTSC_LSP_PLUGINS_FILE", "")
  t.Setenv("TTSC_LSP_PLUGINS_JSON", "")

  var captured lspserver.LSPServerOptions
  c, _, report := newCommand(func(_ context.Context, opts lspserver.LSPServerOptions) error {
    captured = opts
    return nil
  })
  if code := c.runLSP([]string{"--stdio", "--cwd", t.TempDir()}); code != 0 {
    t.Fatalf("expected exit 0, got %d (stderr=%q)", code, report.String())
  }

  if captured.TsgoBinary != expected {
    t.Fatalf("expected TsgoBinary %q, got %q", expected, captured.TsgoBinary)
  }
}
