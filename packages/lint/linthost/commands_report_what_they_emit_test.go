package linthost

import (
  "path/filepath"
  "regexp"
  "strings"
  "testing"
)

// TestCommandsReportWhatTheyEmit verifies what build and transform say of their
// output beside the output itself.
//
// The compiler reports two things only while it emits: a file it cannot write,
// and a declaration it cannot express. The first leaves the build without an
// output and fails it. The second belongs to the declaration file, which
// transform does not return, so the JavaScript still answers.
//
//  1. Build with a report and the time of the lint, and read both from stdout.
//  2. Build where a file occupies the output directory.
//  3. Transform a source whose config asks for declarations, first one that has
//     them and then an anonymous class with a private member, which has none.
//  4. Run the exported command of each on a clean project.
//
// @evidence contracts/testing.md#behavioral-verification Production build and transform answer with the asserted code, the exact shape of the report and the emitted JavaScript.
// @evidence contracts/testing.md#independent-expectations The report lines are the documented ones, and TypeScript numbers the refused write TS5033 and the inexpressible member TS4094.
// @evidence contracts/testing.md#distinguishing-cases An emit that succeeds, one that cannot write and one that only lacks its declaration end in three answers. A declaration that is written does not reach the output of transform.
// @evidence contracts/testing.md#execution-ownership The commands and the compiler run in this Go process on temporary projects. The exported commands write nothing to the streams of the process, because their projects are clean.
func TestCommandsReportWhatTheyEmit(t *testing.T) {
  const clean = "export const value: number = 1;\n"
  seed := func(source string) (string, []string) {
    root := seedLintProject(t, source)
    seedLintRules(t, root, map[string]string{"no-var": "error"})
    writeFile(t, filepath.Join(root, "declared.json"), `{
  "compilerOptions": {"checkers": 1, "skipDefaultLibCheck": true, "target": "ES2022", "module": "ESNext", "strict": true, "declaration": true, "rootDir": "src", "outDir": "dist"},
  "files": ["src/main.ts"]
}
`)
    return root, []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  }

  root, project := seed(clean)
  report := regexp.MustCompile(`^@ttsc/lint time: \d+\.\d{3}s\n@ttsc/lint: emitted=1 files\n  \+ \S.*/dist/main\.js\n$`)
  code, stdout, stderr := runCommand(t, append([]string{"build", "--emit", "--verbose", "--diagnostics"}, project...))
  if code != 0 || stderr != "" || !report.MatchString(stdout) {
    t.Errorf("a build with a report: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  assertFileText(t, filepath.Join(root, "dist", "main.js"), "\"use strict\";\nObject.defineProperty(exports, \"__esModule\", { value: true });\nexports.value = void 0;\nexports.value = 1;\n")

  occupied, project := seed(clean)
  writeFile(t, filepath.Join(occupied, "dist"), "occupied\n")
  code, stdout, stderr = runCommand(t, append([]string{"build"}, project...))
  if code != 2 || stdout != "" || !diagnosticOutputContains(stderr, "TS5033") {
    t.Errorf("a build without a directory for its output: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  assertFileText(t, filepath.Join(occupied, "dist"), "occupied\n")

  for _, declared := range []struct{ source, script, diagnostic string }{
    {clean, "export const value = 1;\n", ""},
    {"export const Hidden = class {\n  private value = 1;\n};\n", "export const Hidden = class {\n    value = 1;\n};\n", "TS4094"},
  } {
    _, project := seed(declared.source)
    code, stdout, stderr = runCommand(t, append([]string{"transform", "--tsconfig", "declared.json", "--file", "src/main.ts"}, project...))
    if code != 0 || stdout != declared.script || (stderr == "") != (declared.diagnostic == "") || !diagnosticOutputContains(stderr, declared.diagnostic) {
      t.Errorf("transform of %q: code=%d stdout=%q stderr=%q", declared.source, code, stdout, stderr)
    }
  }

  root, project = seed(clean)
  out := filepath.Join(root, "transformed.js")
  for name, code := range map[string]int{
    "check":     RunCheck(project),
    "build":     RunBuild(project),
    "fix":       RunFix(project),
    "format":    RunFormat(project),
    "transform": RunTransform(append([]string{"--file", "src/main.ts", "--out", out}, project...)),
  } {
    if code != 0 {
      t.Errorf("the exported %s ended with %d", name, code)
    }
  }
  for _, name := range []string{out, filepath.Join(root, "dist", "main.js")} {
    assertFileText(t, name, strings.Join([]string{
      `"use strict";`,
      `Object.defineProperty(exports, "__esModule", { value: true });`,
      `exports.value = void 0;`,
      `exports.value = 1;`,
      "",
    }, "\n"))
  }
}
