package driver

import "testing"

// TestSessionDiagnosticsKeepReportsWithoutALocation verifies that a report
// about a missing global type stays while any file still raises it.
//
// A checker raises such a report once and upstream stores it with the file that
// was checked first. An edit that ended the need of that file took the report
// along, although an unchanged file still raised it in a cold load.
//
//  1. Load two generators over a library without IterableIterator, and a file
//     that needs none, on one checker.
//  2. Edit the first generator, then end its need, directly and past a syntax
//     error, then end the need of the second.
//  3. Require a cold load's report each time, and require the other files to be
//     checked again only when no stored result held the report any more.
//
// @evidence contracts/testing.md#behavioral-verification Real Session generations answer, with the checked-file count read after each edit.
// @evidence contracts/testing.md#independent-expectations A cold load supplies each report, and the authored sources decide whether TS2318 belongs to it.
// @evidence contracts/testing.md#distinguishing-cases A kept need, an ended one with another file in need, an ended one behind a syntax error, and the last one ending each meet the same files.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory project with one in-process Session the test closes; no native binary starts.
func TestSessionDiagnosticsKeepReportsWithoutALocation(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const generator, plain = "export function* walk() {\n  yield 1;\n}\n", "export const walk = 1;\n"
  write("src/a.ts", generator)
  write("src/b.ts", generator)
  write("src/c.ts", "export const calm = 1;\n")
  session := openResidentSession(t, root, LoadProgramOptions{ForceNoEmit: true, IncrementalDiagnostics: true, SingleThreaded: true})
  defer session.Close()
  first := session.Program().Diagnostics()
  assertMatchesCold(t, root, "initial", session.Program(), first)
  if !containsCode(first, 2318) {
    t.Fatalf("the fixture must miss a global type: %v", first)
  }
  all := session.Program().CheckedFiles()
  for _, step := range []struct {
    name, file, text string
    missing          bool
    checked          int
  }{
    {"the need stays", "src/a.ts", "// moved\n" + generator, true, 1},
    {"another file keeps the need", "src/a.ts", plain, true, all},
    {"the need returns", "src/a.ts", generator, true, 1},
    {"the other file ends its need", "src/b.ts", plain, true, 1},
    {"the other file needs it again", "src/b.ts", generator, true, 1},
    {"a syntax error", "src/a.ts", "export const = ;\n", false, 0},
    {"the need ended behind it", "src/a.ts", plain, true, 1},
    {"nothing needs it", "src/b.ts", plain, false, all},
    {"nothing is lost", "src/a.ts", plain + "// moved\n", false, 1},
  } {
    session.Apply(write(step.file, step.text), step.text)
    report := session.Program().Diagnostics()
    assertMatchesCold(t, root, step.name, session.Program(), report)
    if containsCode(report, 2318) != step.missing {
      t.Errorf("%s: missing global type reported: %v, want %v", step.name, !step.missing, step.missing)
    }
    if checked := session.Program().CheckedFiles(); checked != step.checked {
      t.Errorf("%s: checked %d files, want %d", step.name, checked, step.checked)
    }
  }
}
