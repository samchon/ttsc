package driver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestPreambleReplay verifies that a retained generation still accounts for
// all preamble inputs, even on a certified batch with no named changes (#3228).
//
//  1. Record an empty variable, then replace and remove it. Record the
//     absence in a new generation and supply the empty value again.
//  2. Report a file through a different name and ask which edits matter.
//  3. Distinguish explicit absence from partial, conflicting and incomplete
//     reports, including a hook that reported no files.
//
// @evidence contracts/testing.md#behavioral-verification Real plugin contexts record inputs for both the candidate filter and the full replay.
// @evidence contracts/testing.md#independent-expectations The authored values and distinct path components determine which edits can affect a generation.
// @evidence contracts/testing.md#distinguishing-cases Empty, absent and changed variables differ. A physical name can match when the lexical one cannot. A missing file requires two absence reports.
// @evidence contracts/testing.md#execution-ownership A driver unit controls one temporary directory and one test-scoped variable. Authored reports avoid requiring native links.
func TestPreambleReplay(t *testing.T) {
  root := t.TempDir()
  fresh := func() (*Program, PluginContext) {
    program := &Program{plugins: linkedPluginState{cwd: root, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()}}
    return program, program.plugins.contextAt(0, PluginEntry{})
  }
  const variable = "TTSC_PREAMBLE_REPLAY_VARIABLE"
  t.Setenv(variable, "")
  program, ctx := fresh()
  ctx.Env(variable)
  if !program.PreambleIsCurrent() || program.PreambleReads("") {
    t.Error("an unchanged empty variable invalidated the preamble")
  }
  t.Setenv(variable, "different")
  if program.PreambleIsCurrent() || !program.PreambleReads("") {
    t.Error("kept a changed environment")
  }
  if err := os.Unsetenv(variable); err != nil {
    t.Fatal(err)
  }
  if program.PreambleIsCurrent() {
    t.Error("kept a removed variable")
  }
  program, ctx = fresh()
  ctx.Env(variable)
  if !program.PreambleIsCurrent() {
    t.Error("refused an unchanged absence")
  }
  t.Setenv(variable, "")
  if program.PreambleIsCurrent() {
    t.Error("treated empty as missing")
  }

  file, target := filepath.Join(root, "banner.txt"), filepath.Join(root, "src", "meta.ts")
  program, ctx = fresh()
  hash := strings.Repeat("a", 64)
  ctx.ReportHostInputHash(file, &hash)
  ctx.ReportHostInputRealpath(file, &target)
  if !program.PreambleReads(file) || !program.PreambleReads(target) ||
    !program.PreambleReads("META.ts") || program.PreambleReads("other.ts") {
    t.Error("preamble candidates lost a name or selected an unrelated edit")
  }

  program, ctx = fresh()
  ctx.ReportHostInputHash(file, nil)
  if program.PreambleIsCurrent() || !program.PreambleReads("other.ts") {
    t.Error("kept a missing input without physical absence")
  }
  ctx.ReportHostInputRealpath(file, nil)
  if !program.PreambleIsCurrent() || program.PreambleReads("other.ts") {
    t.Error("refused a proven absent input")
  }
  ctx.ReportHostInputRealpath(file, &target)
  if program.PreambleIsCurrent() || !program.PreambleReads("") {
    t.Error("kept conflicting physical evidence")
  }
  program, ctx = fresh()
  ctx.ReportHostInputHash(file, nil)
  ctx.ReportHostInputRealpath(file, &target)
  if program.PreambleIsCurrent() || !program.PreambleReads("") {
    t.Error("kept a physical target beside a missing file")
  }
  program, ctx = fresh()
  ctx.ReportObservationIncomplete()
  if program.PreambleIsCurrent() || !program.PreambleReads("") || !program.PreambleReads("other.ts") {
    t.Error("an incomplete hook escaped replay")
  }
}
