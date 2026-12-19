package driver

import (
  "fmt"
  "testing"
)

// TestSessionDiagnosticsCheckOnlyWhatAnEditAffects verifies how many files a
// resident Session type-checks after the first edit that follows a cold load
// (#2171).
//
// A load records each file's text hash as its signature, which no declaration
// signature equals. Comparing the two made the first edit of every file check
// all of its transitive importers, even for a comment. The count is the
// regression guard: the report is the same either way.
//
//  1. Load a chain of four modules, each importing the one before, beside an
//     unrelated file, and answer once.
//  2. Apply each case's edits in one batch, as a watch delivers them.
//  3. Require the exact number of checked files and a cold load's report.
//  4. Require an unchanged save to check nothing.
//
// @evidence contracts/testing.md#behavioral-verification A real Session loads, applies and answers; the checked-file count comes from the state that answered, and the report is compared with a cold load.
// @evidence contracts/testing.md#independent-expectations Each count is the number of modules whose own text or imported declarations changed, read from the fixture's import chain.
// @evidence contracts/testing.md#distinguishing-cases Comment, body and unchanged-signature edits separate from exported, inferred, const enum and augmentation changes, and a batch mixes both.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary projects with in-process Sessions that each case closes; no native binary starts.
func TestSessionDiagnosticsCheckOnlyWhatAnEditAffects(t *testing.T) {
  const root = "export function root(): number {\n  return 1;\n}\nexport const enum Level { Low = 1 }\nexport const inferred = () => 1;\n"
  first := "import { inferred, root, Level } from \"./root\";\nexport const first = root() + Level.Low + inferred();\n"
  base := map[string]string{
    "src/root.ts":      root,
    "src/first.ts":     first,
    "src/second.ts":    "import { first } from \"./first\";\nexport const second = first;\n",
    "src/third.ts":     "import { second } from \"./second\";\nexport const third: number = second;\n",
    "src/unrelated.ts": "export const unrelated: number = \"unrelated\";\n",
  }
  type edit struct{ name, text string }
  for _, c := range []struct {
    name    string
    edits   []edit
    checked int
  }{
    {"comment", []edit{{"src/root.ts", "// A comment.\n" + root}}, 1},
    {"body", []edit{{"src/root.ts", "export function root(): number {\n  return 2 + 3;\n}\nexport const enum Level { Low = 1 }\nexport const inferred = () => 1;\n"}}, 1},
    {"exported type", []edit{{"src/root.ts", "export function root(): string {\n  return \"1\";\n}\nexport const enum Level { Low = 1 }\nexport const inferred = () => 1;\n"}}, 4},
    {"inferred return type", []edit{{"src/root.ts", "export function root(): number {\n  return 1;\n}\nexport const enum Level { Low = 1 }\nexport const inferred = () => \"1\";\n"}}, 4},
    {"const enum value", []edit{{"src/root.ts", "export function root(): number {\n  return 1;\n}\nexport const enum Level { Low = 2 }\nexport const inferred = () => 1;\n"}}, 4},
    {"batch of two bodies", []edit{
      {"src/root.ts", "// A comment.\n" + root},
      {"src/second.ts", "import { first } from \"./first\";\n// A comment.\nexport const second = first;\n"},
    }, 2},
    {"batch with one declaration", []edit{
      {"src/root.ts", "// A comment.\n" + root},
      {"src/second.ts", "import { first } from \"./first\";\nexport const second = `${first}`;\n"},
    }, 3},
    {"unchanged save", []edit{{"src/root.ts", root}}, 0},
  } {
    t.Run(c.name, func(t *testing.T) {
      directory := t.TempDir()
      write := residentFixtureWriter(t, directory)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
      for name, text := range base {
        write(name, text)
      }
      session := newIncrementalSession(t, directory)
      defer session.Close()
      assertMatchesCold(t, directory, "initial", session.Program(), session.Program().Diagnostics())
      if loaded, files := session.Program().CheckedFiles(), len(session.Program().TSProgram.SourceFiles()); loaded != files {
        t.Fatalf("the first answer checked %d of %d files", loaded, files)
      }
      for _, edit := range c.edits {
        session.Apply(write(edit.name, edit.text), edit.text)
      }
      assertMatchesCold(t, directory, c.name, session.Program(), session.Program().Diagnostics())
      if checked := session.Program().CheckedFiles(); checked != c.checked {
        t.Fatalf("checked %d files, want %d", checked, c.checked)
      }
    })
  }

  t.Run("every later body edit", func(t *testing.T) {
    directory := t.TempDir()
    write := residentFixtureWriter(t, directory)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
    for name, text := range base {
      write(name, text)
    }
    session := newIncrementalSession(t, directory)
    defer session.Close()
    session.Program().Diagnostics()
    for revision := range 6 {
      text := fmt.Sprintf("// Revision %d.\n%s", revision, root)
      session.Apply(write("src/root.ts", text), text)
      assertMatchesCold(t, directory, text, session.Program(), session.Program().Diagnostics())
      if checked := session.Program().CheckedFiles(); checked != 1 {
        t.Fatalf("revision %d checked %d files, want 1", revision, checked)
      }
    }
  })
}
