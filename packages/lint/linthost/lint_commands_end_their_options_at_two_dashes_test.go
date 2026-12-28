package linthost

import (
  "io"
  "strings"
  "testing"
)

// TestLintCommandsEndTheirOptionsAtTwoDashes verifies that no lint command takes
// an option from behind `--`.
//
// The launcher forwards the command line of the user, where `--` ends the
// options. The lint host dropped the two dashes as an unknown flag and went on
// reading, so an argument behind them chose another project
// (samchon/ttsc#4005).
//
//  1. Parse a line with an option in front of `--` and others behind it for every
//     command with the shared flags, and require the first alone.
//  2. Name the file of a transform behind `--`, and require the refusal of a
//     transform without one.
//
// @evidence contracts/testing.md#behavioral-verification The parser of every command and the transform command run on the forwarded line.
// @evidence contracts/testing.md#independent-expectations The option in front, the defaults behind it and the refusal are authored from the meaning of `--`.
// @evidence contracts/testing.md#distinguishing-cases The option in front takes effect, so a line that is dropped whole fails too. Behind the dashes stand options with a value and without one.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. TestAHostReceivesTheArgumentsThatItCanParse owns every other form of an argument.
func TestLintCommandsEndTheirOptionsAtTwoDashes(t *testing.T) {
  runBesideOthers(t)
  for _, command := range []string{"check", "check-serve", "build", "fix", "format"} {
    opts, err := parseSubcommandFlagsWithIO(command, []string{"--outDir=dist", "--", "--tsconfig=other.json", "--noEmit"}, nil, nil)
    if err != nil {
      t.Errorf("%s: %v", command, err)
      continue
    }
    if opts.outDir != "dist" || opts.tsconfig != "tsconfig.json" || opts.noEmit {
      t.Errorf("%s: outDir %q, tsconfig %q, noEmit %v; want only the option in front of the dashes", command, opts.outDir, opts.tsconfig, opts.noEmit)
    }
  }

  var stderr strings.Builder
  code := RunTransformWithIO([]string{"--cwd=" + t.TempDir(), "--", "--file=main.ts"}, io.Discard, &stderr)
  if code != 2 || !strings.Contains(stderr.String(), "--file is required") {
    t.Errorf("a transform with its file behind the dashes: code %d with %q", code, stderr.String())
  }
}
