package main

import (
  "bytes"
  "errors"
  "os"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestRunHelpVersionAndBadFlagsExitCodes verifies the top-level run dispatcher
// returns the documented exit codes for the command surface: help and version
// short-circuit to 0, also after dump and serve, an unknown command prints usage
// and returns 2, and a flag that dump or serve refuses returns 2. A refused flag
// must be named, and a working-directory failure must carry the literal
// explanatory phrase. A request for help once returned 2 there
// (samchon/ttsc#3582).
//
// These are the non-load paths a user hits with a typo or `--help`; each must
// resolve to a code without building a Program. A getwd that fails stands in for
// an unreadable working directory so the resolve-failure branch is reachable
// without a real filesystem fault.
//
//  1. run --help and run --version exit 0, printing the command name / version.
//  2. run --bogus (unknown command) exits 2 and prints usage.
//  3. run dump and run serve exit 0 for -h and --help and print their flags.
//  4. run dump --nope and run serve --nope exit 2 and name the flag.
//  5. With getwd forced to fail, run dump and run serve exit 2 and explain why.
//
// @evidence contracts/testing.md#behavioral-verification Calls the actual top-level dispatcher in-process. Help and version require status zero and their named text, help after dump and serve requires status zero and a flag of the subcommand, unknown command requires status two and Usage:, dump/serve bad flags require status two and the refused flag on stderr, and both failing cwd branches require status two plus could not resolve working directory. These are returned statuses, not OS exit transport assertions.
// @evidence contracts/testing.md#independent-expectations The expected exit codes (0 for help and version, 2 for an unknown command, a bad dump or serve flag, and a failed working-directory lookup) and message fragments (ttscgraph, Usage:, the authored flag name nope, could not resolve working directory) are literals from the documented command surface, written independently of run. The version check compares with the package's own version variable and the linked compiler's own version, so it proves those strings are printed, not that they are correct.
// @evidence contracts/testing.md#distinguishing-cases run --help and run --version exit 0, printing the command name / version; run --bogus (unknown command) exits 2 and prints usage; run dump and run serve exit 0 for -h and --help; run dump --nope and run serve --nope exit 2 and name the flag; With getwd forced to fail, run dump and run serve exit 2 and explain why.
// @evidence contracts/testing.md#execution-ownership TestRunHelpVersionAndBadFlagsExitCodes is a Go source-unit entry. It calls the top-level run dispatcher in-process with streams and a getwd of its own; every case returns before a Program is loaded or a serve session starts, so nothing is installed, built or launched.
func TestRunHelpVersionAndBadFlagsExitCodes(t *testing.T) {
  run := func(getwd func() (string, error), args ...string) (int, string, string) {
    var output, diagnostics bytes.Buffer
    code := command{stdin: strings.NewReader(""), stdout: &output, stderr: &diagnostics, getwd: getwd}.run(args)
    return code, output.String(), diagnostics.String()
  }

  // --help exits 0 and names the command on stdout.
  code, output, _ := run(os.Getwd, "--help")
  if code != 0 {
    t.Fatalf("run --help exit = %d, want 0", code)
  }
  if !strings.Contains(output, "ttscgraph") {
    t.Fatalf("run --help did not print the command name:\n%s", output)
  }

  // --version exits 0 and prints a version-ish string.
  code, output, _ = run(os.Getwd, "--version")
  if code != 0 {
    t.Fatalf("run --version exit = %d, want 0", code)
  }
  if !strings.Contains(output, "ttscgraph") || !strings.Contains(output, version) {
    t.Fatalf("run --version did not print a version string:\n%s", output)
  }
  if want := "typescript " + graph.TypescriptVersion() + ","; !strings.Contains(output, want) {
    t.Fatalf("run --version did not name the linked compiler %q:\n%s", want, output)
  }

  // An unknown command is an invalid invocation: print usage and exit 2.
  code, _, diagnostics := run(os.Getwd, "--bogus")
  if code != 2 {
    t.Fatalf("run --bogus exit = %d, want 2", code)
  }
  if !strings.Contains(diagnostics, "Usage:") {
    t.Fatalf("run --bogus exited 2 but did not print usage:\n%s", diagnostics)
  }

  failing := func() (string, error) { return "", errors.New("boom") }
  for _, subcommand := range []string{"dump", "serve"} {
    // Help is what was asked for, so it is no failure.
    for _, help := range []string{"-h", "--help"} {
      code, _, diagnostics := run(os.Getwd, subcommand, help)
      if code != 0 || !strings.Contains(diagnostics, "-tsconfig") {
        t.Fatalf("run %s %s exit = %d, want 0 and the flags:\n%s", subcommand, help, code, diagnostics)
      }
    }

    // An unknown flag is an invalid invocation: the command's flag.Parse
    // fails -> 2 and names it.
    code, _, diagnostics := run(os.Getwd, subcommand, "--nope")
    if code != 2 || !strings.Contains(diagnostics, "nope") {
      t.Fatalf("run %s --nope exit = %d, want 2 and the refused flag:\n%s", subcommand, code, diagnostics)
    }

    // A getwd failure (no --cwd given) is an invalid invocation -> 2,
    // explained. serve finds it before it touches stdin.
    code, _, diagnostics = run(failing, subcommand)
    if code != 2 {
      t.Fatalf("run %s with getwd failure exit = %d, want 2", subcommand, code)
    }
    if !strings.Contains(diagnostics, "could not resolve working directory") {
      t.Fatalf("%s: getwd failure did not explain itself:\n%s", subcommand, diagnostics)
    }
  }
}
