package driver_test

import (
  "bytes"
  "fmt"
  "path/filepath"
  "regexp"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDiagnosticsStandWhereTheAuthorWrote verifies that every finding of a
// build is counted once and shown at a position of the authored text, or at none.
//
// A source preamble is parsed in front of the author's text, so the compiler's
// own positions name lines the file on disk does not have. An error inside the
// preamble has no authored line at all; without its report a failing build
// explains nothing, and a clamped line would be a false one. A plugin's findings
// share the renderer and bring offsets nobody has checked.
//
//  1. Load one module, one script with a hashbang line and one declaration file,
//     each with one error, with and without a preamble that has an error too.
//  2. Require each authored error at its line, column, offset and length, and
//     the error of the preamble without a position, in the values and on screen.
//  3. Add lint findings with offsets outside the text, findings without a source
//     and plain ones. Require bounded spans, the order of the source, each
//     message with its severity, and warnings left out of the count.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram, Diagnostics, NewLintDiagnostic, CountErrors and WritePrettyDiagnostics run over two real Programs, and their values and text are read.
// @evidence contracts/testing.md#independent-expectations A marker in the authored text gives each position, the length of the text bounds each span, and the codes and the message of a missing module are the compiler's published ones.
// @evidence contracts/testing.md#distinguishing-cases The preamble stands at the start of a file, after a hashbang line and nowhere in a declaration file; spans are negative, reversed, empty, beyond the end and valid; warnings stand beside errors, and an empty list prints nothing.
// @evidence contracts/testing.md#execution-ownership This Go unit loads two small Programs in process and writes into a local buffer. A position no plugin has authored belongs to the case of failing plugin emits.
func TestDiagnosticsStandWhereTheAuthorWrote(t *testing.T) {
  const module = "export interface IUser {\n  id: string;\n}\n\nexport const bad: number = \"not a number\";\n"
  const injected = "/**\n * Copyright\n * MIT License\n *\n * @packageDocumentation\n */\nimport { missing } from \"./nowhere\";\n"
  sources := []struct {
    name, text, marker string
    code               int32
  }{
    {"index.ts", module, "bad", 2322},
    {"script.ts", "#!/usr/bin/env node\n" + module, "bad", 2322},
    {"types.d.ts", "export interface Named {\n  name: Missing;\n}\n", "Missing", 2304},
  }
  root := t.TempDir()
  for _, source := range sources {
    writeProjectFile(t, root, source.name, source.text)
  }
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"module":"commonjs","target":"es2020","strict":true},"files":["index.ts","script.ts","types.d.ts"]}`)
  ansi := regexp.MustCompile("\x1b\\[[0-9;]*m")
  render := func(diagnostics []driver.Diagnostic) string {
    var out bytes.Buffer
    driver.WritePrettyDiagnostics(&out, diagnostics, root)
    return ansi.ReplaceAllString(out.String(), "")
  }

  for _, preamble := range []string{injected, ""} {
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true, SourcePreamble: preamble})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", err, diagnostics)
    }
    t.Cleanup(func() { _ = program.Close() })
    diagnostics = program.Diagnostics()
    want := len(sources)
    if preamble != "" {
      want += 2
    }
    if len(diagnostics) != want || driver.CountErrors(diagnostics) != want {
      t.Fatalf("preamble %q: %d errors in %v, want %d", preamble, driver.CountErrors(diagnostics), diagnostics, want)
    }
    find := func(name string, code int32) driver.Diagnostic {
      t.Helper()
      for _, diagnostic := range diagnostics {
        if diagnostic.Code == code && filepath.Base(filepath.FromSlash(diagnostic.File)) == name {
          return diagnostic
        }
      }
      t.Fatalf("preamble %q: %s lacks TS%d: %v", preamble, name, code, diagnostics)
      return driver.Diagnostic{}
    }
    screen := render(diagnostics)
    for _, source := range sources {
      start := strings.Index(source.text, source.marker)
      line := strings.Count(source.text[:start], "\n") + 1
      column := start - strings.LastIndex(source.text[:start], "\n")
      found := find(source.name, source.code)
      if found.Line != line || found.Column != column || found.Start == nil || *found.Start != start || found.Length == nil || *found.Length != len(source.marker) {
        t.Errorf("preamble %q: %s is reported at %+v, want %d:%d", preamble, source.name, found, line, column)
      }
      if anchor := fmt.Sprintf("%s:%d:%d - error TS%d", source.name, line, column, source.code); strings.Count(screen, anchor) != 1 {
        t.Errorf("preamble %q: %q does not stand once in:\n%s", preamble, anchor, screen)
      }
      if quoted := strings.TrimSpace(strings.Split(source.text, "\n")[line-1]); !strings.Contains(screen, quoted) {
        t.Errorf("preamble %q: %q is not quoted in:\n%s", preamble, quoted, screen)
      }
      if preamble == "" || source.name == "types.d.ts" {
        continue
      }
      const message = "Cannot find module './nowhere' or its corresponding type declarations."
      inside := find(source.name, 2307)
      if inside.Message != message || inside.Line != 0 || inside.Column != 0 || inside.Start != nil || inside.Length != nil {
        t.Errorf("%s: the error of the preamble is %+v", source.name, inside)
      }
      if report := "  - error TS2307: " + filepath.ToSlash(filepath.Join(root, source.name)) + ": " + message; strings.Count(screen, report) != 1 {
        t.Errorf("%q does not stand once in:\n%s", report, screen)
      }
    }
    // The explanation of generated code belongs to a node a plugin made.
    for _, foreign := range []string{"MIT License", "@packageDocumentation", "import { missing }", "generated code"} {
      if strings.Contains(screen, foreign) {
        t.Errorf("preamble %q: the author never wrote %q:\n%s", preamble, foreign, screen)
      }
    }
    if preamble != "" {
      continue
    }

    source := program.SourceFile(filepath.Join(root, "index.ts"))
    if source == nil {
      t.Fatal("index.ts is not in the Program")
    }
    end := len(module)
    for _, row := range []struct {
      message       string
      pos, end      int
      start, length int
      severity      driver.Severity
    }{
      {"an empty span", 0, 0, 0, 1, driver.SeverityWarning},
      {"a negative start", -8, 4, 0, 4, driver.SeverityError},
      {"a reversed span", 8, 2, 8, 1, driver.SeverityError},
      {"a valid span", 7, 12, 7, 5, driver.SeverityError},
      {"an empty span at the end", end, end, end, 0, driver.SeverityError},
      {"a span beyond the end", end + 10, end + 20, end, 0, driver.SeverityError},
    } {
      finding := driver.NewLintDiagnostic(source, row.pos, row.end, 9501, row.severity, row.message)
      if finding.Start == nil || *finding.Start != row.start || finding.Length == nil || *finding.Length != row.length {
        t.Errorf("%s became %+v, want %d and %d", row.message, finding, row.start, row.length)
      }
      if row.start == 0 && (finding.Line != 1 || finding.Column != 1) {
        t.Errorf("%s stands at %d:%d", row.message, finding.Line, finding.Column)
      }
      if finding.IsError() != (row.severity == driver.SeverityError) {
        t.Errorf("%s lost its severity", row.message)
      }
      // The severity a rule was configured with outlives a changed field.
      relabeled := finding
      relabeled.Severity = driver.SeverityError
      if row.severity == driver.SeverityError {
        relabeled.Severity = driver.SeverityWarning
      }
      if relabeled.IsError() != finding.IsError() {
        t.Errorf("%s changed its severity with a field of the copy", row.message)
      }
      diagnostics = append(diagnostics, finding)
    }
    detached := driver.NewLintDiagnostic(nil, -1, -1, 7001, driver.SeverityWarning, "a detached warning")
    if detached.File != "" || detached.Line != 0 || detached.Column != 0 || detached.Start != nil || detached.Length != nil || detached.Code != 7001 {
      t.Errorf("a finding without a source stands at %+v", detached)
    }
    diagnostics = append(diagnostics, detached,
      driver.Diagnostic{Severity: driver.SeverityWarning, Code: 1001, Message: "advice"},
      driver.Diagnostic{Code: 1002, Message: "failure"},
      driver.Diagnostic{File: "src/main.ts", Line: 2, Column: 4, Message: "plain"},
    )
    if errors := driver.CountErrors(diagnostics); errors != want+5+2 {
      t.Errorf("%d findings count as errors, want %d", errors, want+5+2)
    }
    screen = render(diagnostics)
    for _, text := range []string{
      "warning TS9501: an empty span\n", "error TS9501: a negative start\n", "error TS9501: a reversed span\n", "error TS9501: a valid span\n",
      "error TS9501: an empty span at the end\n", "error TS9501: a span beyond the end\n", "warning TS7001: a detached warning\n",
      "  - warning TS1001: advice\n", "  - error TS1002: failure\n", "  - error: src/main.ts:2:4: plain\n",
    } {
      if strings.Count(screen, text) != 1 {
        t.Errorf("%q does not stand once in:\n%s", text, screen)
      }
    }
    // The compiler's findings were handed over first.
    if strings.Index(screen, "a reversed span") > strings.Index(screen, "index.ts:5:14") || strings.Index(screen, "a span beyond the end") < strings.Index(screen, "index.ts:5:14") {
      t.Errorf("the findings do not follow the source:\n%s", screen)
    }
    if text := render(nil); text != "" {
      t.Errorf("no finding prints %q", text)
    }
  }
}
