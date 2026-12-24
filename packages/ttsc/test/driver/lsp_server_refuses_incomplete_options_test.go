package driver_test

import (
  "context"
  "errors"
  "io"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPServerRefusesIncompleteOptions verifies that RunLSPServer refuses what
// it cannot serve before it runs anything the caller supplied.
//
// The real runner's own rules, a missing and a relative tsgo path, stand in
// TestNativeUpstreamRunsTsgoOverStdio.
//
//  1. Omit the directory, supply a validator without its runner, and supply a
//     validator that refuses.
//  2. Require the error of each, and which supplied function was called.
//
// @evidence contracts/testing.md#behavioral-verification RunLSPServer returns each refusal; the supplied validator and runner record their calls.
// @evidence contracts/testing.md#independent-expectations The two sentinels are the documented preconditions and the third error is the validator's own.
// @evidence contracts/testing.md#distinguishing-cases Every row is complete except for the one thing it names; only the last one may reach its validator.
// @evidence contracts/testing.md#execution-ownership Go unit in test/driver; no session and no process starts.
func TestLSPServerRefusesIncompleteOptions(t *testing.T) {
  refusal := errors.New("the validator refused")
  for _, row := range []struct {
    name, cwd      string
    runner         bool
    want           error
    validatorCalls int
  }{
    {"no directory", "", true, driver.ErrLSPCwdRequired, 0},
    {"validator without a runner", "project", false, driver.ErrLSPUpstreamRunnerRequired, 0},
    {"refusing validator", "project", true, refusal, 1},
  } {
    t.Run(row.name, func(t *testing.T) {
      validated, ran := 0, false
      upstream := driver.LSPUpstream{Validator: func(driver.LSPServerOptions) error {
        validated++
        return refusal
      }}
      if row.runner {
        upstream.Runner = func(context.Context, io.Reader, io.Writer, driver.LSPServerOptions) error {
          ran = true
          return nil
        }
      }
      err := driver.RunLSPServer(t.Context(), driver.LSPServerOptions{
        In: strings.NewReader(""), Out: io.Discard, Err: io.Discard, Cwd: row.cwd, Upstream: upstream,
      })
      if !errors.Is(err, row.want) || validated != row.validatorCalls || ran {
        t.Fatalf("returned %v after %d validations, ran %t; want %v", err, validated, ran, row.want)
      }
    })
  }
}
