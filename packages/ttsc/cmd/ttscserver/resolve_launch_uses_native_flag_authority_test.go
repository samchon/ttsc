package main

import (
  "bytes"
  "context"
  "encoding/json"
  "errors"
  "io"
  "os"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/lspserver"
)

// TestResolveLaunchUsesNativeFlagAuthority verifies preparation queries use the
// host's full native argument contract before project-dependent work.
//
// The literal expectations follow flag.FlagSet's documented one/two-dash forms,
// replacement assignments and stop rules, plus this command's metadata/default
// contract. Opaque paths and deliberately unreadable manifest transports ensure
// these queries never prepare plugins, consume manifests or start an LSP host.
//
//  1. Query valid replacement, spelling, termination, default and metadata cases.
//  2. Require exact effective project/binary values and explicit-config meaning.
//  3. Query malformed/unknown/transport refusals and a failed cwd default, beside
//     a request for help after other flags, which is no refusal (#3639).
//  4. Require native status/diagnostic categories and untouched manifest state.
//
// @evidence contracts/testing.md#behavioral-verification Actual run enters the private query and returns parsed launch JSON or native invocation refusal; the command's host and signals fail the test on accidental server startup, and inherited private manifest transports remain untouched.
// @evidence contracts/testing.md#independent-expectations Literal final assignments, documented FlagSet stop/spelling/value rules, native tsconfig default, environment binary fallback and zero/two statuses prescribe the expected values without deriving them from another invocation of the parser.
// @evidence contracts/testing.md#distinguishing-cases Repeated mixed equals/space and one/two-dash assignments, equal duplicates, terminator, first positional, dash-only positional, flag-looking string value, trimmed/blank values, default cwd/config/binary, all metadata aliases and invalid string/bool/duration/unknown/triple-dash/missing-stdio cases remain named subtests. A failed getwd has its own native refusal.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the actual command parser/JSON writer in-process on a command with its own streams, folder, host and signals, and with t.Setenv. Paths are opaque data and no artifact build, filesystem project preparation, compiler or real server executes; dynamic subtests are owned by this selected Test declaration.
func TestResolveLaunchUsesNativeFlagAuthority(t *testing.T) {
  t.Setenv("TTSC_TSGO_BINARY", " /environment-tsgo ")
  t.Setenv("TTSC_LSP_PLUGINS_FILE", "must-not-be-read")
  t.Setenv("TTSC_LSP_PLUGINS_JSON", "must-not-be-decoded")
  getwd := func() (string, error) { return "/process-cwd", nil }
  query := func(args ...string) (code int, out, errOut *bytes.Buffer) {
    c, out, errOut := newCommand(func(context.Context, lspserver.LSPServerOptions) error {
      t.Fatal("preparation query started an LSP host")
      return nil
    })
    c.getwd = getwd
    c.notifyContext = func(context.Context, ...os.Signal) (context.Context, context.CancelFunc) {
      t.Fatal("preparation query installed signal handling")
      return context.Background(), func() {}
    }
    return c.run(append([]string{"--ttsc-resolve-launch"}, args...)), out, errOut
  }

  for _, test := range []struct {
    name     string
    args     []string
    cwd      string
    config   string
    explicit bool
    tsgo     string
  }{
    {"last assignments", []string{"--stdio", "--cwd", "/a", "-cwd=/b", "--tsconfig=first.json", "-tsconfig", "last.json", "--tsgo=/first", "-tsgo", "/last"}, "/b", "last.json", true, "/last"},
    {"equal duplicates", []string{"-stdio", "-cwd=/b", "--cwd", "/b", "-tsconfig=last.json", "--tsconfig=last.json"}, "/b", "last.json", true, "/environment-tsgo"},
    {"terminator", []string{"--stdio", "--cwd=/a", "--", "--cwd=/b", "--tsconfig=ignored.json", "--unknown"}, "/a", "tsconfig.json", false, "/environment-tsgo"},
    {"positional", []string{"--stdio", "--cwd=/a", "position", "--cwd=/b"}, "/a", "tsconfig.json", false, "/environment-tsgo"},
    {"dash positional", []string{"--stdio", "-", "--cwd=/b"}, "/process-cwd", "tsconfig.json", false, "/environment-tsgo"},
    {"flag-looking value", []string{"--stdio", "--cwd", "--literal-value"}, "--literal-value", "tsconfig.json", false, "/environment-tsgo"},
    {"trimmed values", []string{"--stdio", "--cwd= /b ", "--tsconfig= last.json ", "--tsgo= /last "}, "/b", "last.json", true, "/last"},
    {"blank replacements", []string{"--stdio", "--cwd=/a", "--cwd= ", "--tsconfig=first.json", "--tsconfig= ", "--tsgo=/first", "--tsgo= "}, "/process-cwd", "", true, "/environment-tsgo"},
    {"defaults", []string{"--stdio"}, "/process-cwd", "tsconfig.json", false, "/environment-tsgo"},
    {"later boolean override", []string{"--stdio=false", "-stdio=true", "--progress-delay=1s", "--clientProcessId=42"}, "/process-cwd", "tsconfig.json", false, "/environment-tsgo"},
  } {
    t.Run(test.name, func(t *testing.T) {
      code, out, errOut := query(test.args...)
      if code != 0 {
        t.Fatalf("query status %d: %s", code, errOut.String())
      }
      var actual lspLaunchOptions
      if err := json.Unmarshal(out.Bytes(), &actual); err != nil {
        t.Fatal(err)
      }
      if !actual.LSP || actual.Cwd != test.cwd || actual.Tsconfig != test.config || actual.TsconfigExplicit != test.explicit || actual.TsgoBinary != test.tsgo {
        t.Fatalf("unexpected launch selection: %s", out.String())
      }
      if errOut.Len() != 0 {
        t.Fatalf("unexpected stderr: %s", errOut.String())
      }
    })
  }

  for _, head := range []string{"", "help", "-h", "--help", "version", "-v", "--version"} {
    t.Run("metadata "+head, func(t *testing.T) {
      var args []string
      if head != "" {
        args = []string{head, "--stdio", "--unknown"}
      }
      code, out, errOut := query(args...)
      if code != 0 {
        t.Fatalf("metadata status %d: %s", code, errOut.String())
      }
      var actual lspLaunchOptions
      if err := json.Unmarshal(out.Bytes(), &actual); err != nil {
        t.Fatal(err)
      }
      if actual.LSP || errOut.Len() != 0 {
        t.Fatalf("metadata prepared LSP: %s %s", out.String(), errOut.String())
      }
    })
  }

  // Help is what was asked for, so it is no failure, and it needs no project.
  for _, args := range [][]string{{"--stdio", "--cwd=/a", "--help"}, {"--cwd=/a", "-h", "--unknown"}} {
    t.Run("help among flags", func(t *testing.T) {
      code, out, errOut := query(args...)
      var actual lspLaunchOptions
      if code != 0 || json.Unmarshal(out.Bytes(), &actual) != nil || actual != (lspLaunchOptions{}) {
        t.Errorf("a query for help exits %d with %q, want 0 and no server", code, out)
      }
      c, _, started := newCommand(func(context.Context, lspserver.LSPServerOptions) error {
        t.Error("a request for help started an LSP host")
        return nil
      })
      if code := c.run(args); code != 0 {
        t.Errorf("a request for help exits %d, want 0", code)
      }
      for _, usage := range []string{errOut.String(), started.String()} {
        if !strings.Contains(usage, "-tsconfig") {
          t.Errorf("a request for help printed %q", usage)
        }
      }
    })
  }

  for _, test := range []struct {
    name       string
    args       []string
    diagnostic string
  }{
    {"unknown", []string{"--stdio", "--cwd=/missing", "--unknown"}, "flag provided but not defined: -unknown"},
    {"missing string", []string{"--stdio", "--tsconfig"}, "flag needs an argument: -tsconfig"},
    {"invalid bool", []string{"--stdio=maybe"}, "invalid boolean value \"maybe\" for -stdio"},
    {"invalid duration", []string{"--stdio", "--progress-delay=invalid"}, "invalid value \"invalid\" for flag -progress-delay"},
    {"triple dash", []string{"--stdio", "---cwd=/a"}, "bad flag syntax"},
    {"missing stdio", []string{"--cwd=/a"}, "only --stdio transport is supported"},
    {"final false", []string{"--stdio", "-stdio=false"}, "only --stdio transport is supported"},
  } {
    t.Run(test.name, func(t *testing.T) {
      code, out, errOut := query(test.args...)
      if code != 2 {
        t.Fatalf("refusal status %d", code)
      }
      if out.Len() != 0 || !strings.Contains(errOut.String(), test.diagnostic) {
        t.Fatalf("unexpected refusal stdout=%q stderr=%q", out.String(), errOut.String())
      }
    })
  }
  getwd = func() (string, error) { return "", errors.New("unavailable-cwd") }
  code, out, errOut := query("--stdio")
  if code != 2 {
    t.Fatalf("getwd refusal status %d", code)
  }
  if out.Len() != 0 || !strings.Contains(errOut.String(), "could not resolve working directory: unavailable-cwd") {
    t.Fatalf("unexpected cwd refusal: %q %q", out.String(), errOut.String())
  }
  // The launcher must not start a server from an answer it could not read.
  reader, writer := io.Pipe()
  _ = reader.Close()
  c, _, report := newCommand(nil)
  c.stdout = writer
  if code := c.run([]string{"--ttsc-resolve-launch", "--help"}); code != 1 || !strings.Contains(report.String(), "write launch options: "+io.ErrClosedPipe.Error()) {
    t.Errorf("an answer without a reader ended with %d: %q", code, report)
  }
  if os.Getenv("TTSC_LSP_PLUGINS_FILE") != "must-not-be-read" || os.Getenv("TTSC_LSP_PLUGINS_JSON") != "must-not-be-decoded" {
    t.Fatal("query consumed inherited manifest state")
  }
}
