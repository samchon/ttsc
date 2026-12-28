package ttsc_test

import (
  "slices"
  "testing"
)

// TestUtilityFilterHostArgsKeepsWhatTheHostDeclares verifies which arguments of
// the launcher reach the flag parser of a utility host.
//
// The launcher sends the flags of the whole toolchain. An unknown one ends the
// host with a usage error, and a declared one that is dropped or cut is silently
// ignored.
//
//  1. Filter each argument list.
//  2. Require the exact arguments that are left.
//
// @evidence contracts/testing.md#behavioral-verification The filter that every utility command applies runs on each list.
// @evidence contracts/testing.md#independent-expectations Each remaining list is an authored literal.
// @evidence contracts/testing.md#distinguishing-cases An unknown flag loses a separate value but not a following flag, a declared one keeps its value even when that starts with dashes, and nothing after the delimiter passes.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over literal arguments; no project is loaded and no process starts.
func TestUtilityFilterHostArgsKeepsWhatTheHostDeclares(t *testing.T) {
  const forwarded = `--tsgo-args=["--strict","--target","es2020"]`
  for _, row := range []struct{ args, want []string }{
    {
      []string{"--cwd", "/project", "--cache-dir", ".ttsc", "--emit", "--binary=/tsgo", "--plugins-json", "[]", "src/main.ts", "--", "--cwd", "/other"},
      []string{"--cwd", "/project", "--emit", "--plugins-json", "[]", "src/main.ts"},
    },
    {[]string{"--cwd=/project", forwarded, "--plugins-json=[]"}, []string{"--cwd=/project", forwarded, "--plugins-json=[]"}},
    {[]string{"--cache-dir", "--emit"}, []string{"--emit"}},
    {[]string{"--outDir", "--emit"}, []string{"--outDir", "--emit"}},
  } {
    if got := utilityFilterHostArgs(row.args); !slices.Equal(got, row.want) {
      t.Errorf("%q leaves %q, want %q", row.args, got, row.want)
    }
  }
}
