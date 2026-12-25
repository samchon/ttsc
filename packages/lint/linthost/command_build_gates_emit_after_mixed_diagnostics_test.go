package linthost

import (
  "bytes"
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandBuildGatesEmitAfterMixedDiagnostics verifies the Program reports
// both producers once and blocks emission until their errors are resolved.
//
//  1. Put a lint error, a type error and a lint warning on distinct lines.
//  2. Require one interleaved report and no emitted file.
//  3. Repair only the errors and require output alongside the same warning.
//
// @evidence contracts/testing.md#behavioral-verification RunBuildWithIO loads real JSON rules, checks compiler and lint diagnostics in source order, gates actual writes on errors, and emits after the authored repair with its warning intact.
// @evidence contracts/testing.md#independent-expectations The var on line one, string-to-number assignment on line two and console call on line three independently prescribe these diagnostics. The repaired file exports the literal value seven; no expected diagnostic or emitted value is derived from the compiler output.
// @evidence contracts/testing.md#distinguishing-cases Exactly one report per diagnostic distinguishes repetition from genuinely distinct findings. The lint/type/lint interleave rejects either producer-first ordering. The same warning on each side of the error gate distinguishes warning-only emission from failing emission.
// @evidence contracts/testing.md#execution-ownership This direct Go unit invokes the lint producer with invocation-owned writers and real source in one private project. It starts no external compiler, launcher or evaluator. The launcher recovery decision and plugin transport belong to their real-boundary cases.
func TestCommandBuildGatesEmitAfterMixedDiagnostics(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "var mutable = 1;\nexport const value: number = \"wrong\";\nconsole.log(mutable);\n")
  seedLintRules(t, root, map[string]string{"no-var": "error", "no-console": "warning"})
  arguments := []string{"--cwd", root, "--plugins-json", lintManifest(t), "--emit"}
  output := filepath.Join(root, "dist", "main.js")
  var stdout, stderr bytes.Buffer
  code := fixtureProcess.buildProject(arguments, &stdout, &stderr, nil)
  report := stderr.String()
  if code != 2 || stdout.Len() != 0 {
    t.Fatalf("want a diagnosed failed build without stdout: code=%d stdout=%q stderr=%q", code, stdout.String(), report)
  }
  previous := -1
  for _, marker := range []string{"[no-var]", "TS2322", "[no-console]"} {
    position := strings.Index(report, marker)
    if strings.Count(report, marker) != 1 || position <= previous {
      t.Fatalf("want one %s in source order: %s", marker, report)
    }
    previous = position
  }
  if _, err := os.Stat(output); !errors.Is(err, fs.ErrNotExist) {
    t.Fatalf("failed build published %s or could not prove absence: %v", output, err)
  }

  writeFile(t, filepath.Join(root, "src", "main.ts"), "const mutable = 1;\nexport const value: number = 7;\nconsole.log(mutable);\n")
  stdout.Reset()
  stderr.Reset()
  code = fixtureProcess.buildProject(arguments, &stdout, &stderr, nil)
  report = stderr.String()
  if code != 0 || stdout.Len() != 0 || strings.Count(report, "[no-console]") != 1 || strings.Contains(report, "[no-var]") || strings.Contains(report, "TS2322") {
    t.Fatalf("want a successful warning-only build: code=%d stdout=%q stderr=%q", code, stdout.String(), report)
  }
  compiled, err := os.ReadFile(output)
  if err != nil || !bytes.Contains(compiled, []byte("exports.value = 7;")) {
    t.Fatalf("want the emitted numeric export: output=%q error=%v", compiled, err)
  }
}
