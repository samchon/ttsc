package ttsc_test

import (
  "bytes"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// TestUtilityCommandAnswersWhatItCannotRun verifies every command line of a
// utility host that ends before a project is loaded.
//
// Only the first token chooses the command, and the launcher appends flags of
// its own to all of them. A flag that reaches the parser by mistake, or a
// command that exits with success after it refused its options, would turn a
// broken build into a silent one.
//
//  1. Give the dispatcher the arguments of each row under two package names.
//  2. Require the status, the whole output and the start of the report, which
//     is all of it when the row ends it with a line break.
//
// @evidence contracts/testing.md#behavioral-verification The dispatcher of all standalone utility hosts runs with the real build, transform and check behind it.
// @evidence contracts/testing.md#independent-expectations Each status and report is an authored literal of the command contract.
// @evidence contracts/testing.md#distinguishing-cases An absent token differs from an empty one, an unknown command from a flag, and a refused option from the launcher's own flags around it.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over buffers; no project is loaded and no process starts.
func TestUtilityCommandAnswersWhatItCannotRun(t *testing.T) {
  const required = "NAME: command required (expected build|transform|check|version)\n"
  type row struct {
    args   []string
    status int
    output string
    report string
  }
  rows := []row{
    {nil, 2, "", required},
    {[]string{}, 2, "", required},
    {[]string{""}, 2, "", "NAME: unknown command \"\"\n"},
    {[]string{"output"}, 2, "", "NAME: unknown command \"output\"\n"},
    {[]string{"--bogus", "check"}, 2, "", "NAME: unknown command \"--bogus\"\n"},
    // The second token is wrong for build and must not be read.
    {[]string{"version", "build", "--plugins-json={"}, 0, "NAME 1.2.3\n", ""},
    {[]string{"-v"}, 0, "NAME 1.2.3\n", ""},
    {[]string{"--version"}, 0, "NAME 1.2.3\n", ""},
    {[]string{"build", "--emit", "--noEmit"}, 2, "", "ttsc utility: --emit and --noEmit are mutually exclusive\n"},
    {[]string{"build", "--binary=/tsgo", "--cache-dir", "cache", "--emit", "--noEmit", "--", "--unknown"}, 2, "", "ttsc utility: --emit and --noEmit are mutually exclusive\n"},
  }
  for _, command := range []string{"build", "transform", "check"} {
    rows = append(rows,
      row{[]string{command, "--plugins-json={"}, 2, "", "ttsc utility: invalid --plugins-json"},
      row{[]string{command, "--cwd"}, 2, "", "flag needs an argument"},
    )
  }
  for _, name := range []string{"@ttsc/banner", "@ttsc/strip"} {
    for _, row := range rows {
      var output, report bytes.Buffer
      status := utility.RunCommandWithIO(name, "1.2.3", row.args, &output, &report)
      wantOutput, wantReport := strings.ReplaceAll(row.output, "NAME", name), strings.ReplaceAll(row.report, "NAME", name)
      reported := strings.HasPrefix(report.String(), wantReport)
      if wantReport == "" || strings.HasSuffix(wantReport, "\n") {
        reported = report.String() == wantReport
      }
      if status != row.status || output.String() != wantOutput || !reported {
        t.Errorf("%s %q: status %d, output %q, report %q; want %d, %q, %q", name, row.args, status, &output, &report, row.status, wantOutput, wantReport)
      }
    }
  }
}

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
