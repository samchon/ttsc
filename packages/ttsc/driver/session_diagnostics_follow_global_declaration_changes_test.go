package driver

import "testing"

// TestSessionDiagnosticsFollowGlobalDeclarationChanges verifies a resident
// Session answers as a cold load after a change to declarations no import
// names, and still reuses results when those declarations stay the same.
//
// Consumers of a global have no edge to the file that declares it. TypeScript
// 7.0 computes the list of all files for such a change and then discards it, so
// a resident report kept errors a cold load no longer gave.
//
//  1. Load a global script, a module that augments the global scope, consumers
//     of both and unrelated files, and answer once.
//  2. Edit one global file per case, some behind a syntax error in another file
//     so the change settles one generation later.
//  3. Require a cold load's report, and whether the whole Program was checked.
//
// @evidence contracts/testing.md#behavioral-verification Real Session generations answer and are compared with cold loads; the checked-file count separates reuse from a full check.
// @evidence contracts/testing.md#independent-expectations The cold load is the oracle, and the count is every source file or the edited one, read from the Program and the fixture.
// @evidence contracts/testing.md#distinguishing-cases Scripts, global augmentations and files that stop or start being global change with, without and behind a syntax error; comments keep reuse.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary projects with in-process Sessions that each case closes; no native binary starts.
func TestSessionDiagnosticsFollowGlobalDeclarationChanges(t *testing.T) {
  const broken = "export const other: number = ;\n"
  type edit struct{ name, text string }
  for _, c := range []struct {
    name  string
    edits []edit
    whole bool
  }{
    {"script comment", []edit{{"src/globals.ts", "// A comment.\nvar shared: number = 1;\n"}}, false},
    {"script type", []edit{{"src/globals.ts", "var shared: string = \"1\";\n"}}, true},
    {"augmentation comment", []edit{{"src/augment.ts", "// A comment.\nexport {};\ndeclare global { interface Window2 { size: number } }\n"}}, false},
    {"augmentation type", []edit{{"src/augment.ts", "export {};\ndeclare global { interface Window2 { size: string } }\n"}}, true},
    {"script becomes a module", []edit{{"src/globals.ts", "export var shared: number = 1;\n"}}, true},
    {"module becomes a script", []edit{{"src/other.ts", "var added: number = 1;\n"}}, true},
    {"script type behind a syntax error", []edit{
      {"src/other.ts", broken}, {"src/globals.ts", "var shared: string = \"1\";\n"}, {"src/other.ts", "export const other: number = 2;\n"},
    }, true},
    {"script leaves the global scope behind a syntax error", []edit{
      {"src/other.ts", broken}, {"src/globals.ts", "export var shared: number = 1;\n"}, {"src/globals.ts", "export var shared: number = 2;\n"}, {"src/other.ts", "export const other: number = 2;\n"},
    }, true},
  } {
    t.Run(c.name, func(t *testing.T) {
      root := t.TempDir()
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
      write("src/globals.ts", "var shared: number = 1;\n")
      write("src/augment.ts", "export {};\ndeclare global { interface Window2 { size: number } }\n")
      write("src/reads.ts", "export const text: string = shared;\nexport const size = (value: Window2): string => value.size;\n")
      write("src/writes.ts", "export const count: number = shared;\nexport const size = (value: Window2): number => value.size;\n")
      write("src/missing.ts", "export const missing = added;\n")
      write("src/other.ts", "export const other: number = 1;\n")
      session := newIncrementalSession(t, root)
      defer session.Close()
      assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())
      for _, edit := range c.edits {
        session.Apply(write(edit.name, edit.text), edit.text)
        assertMatchesCold(t, root, edit.name+": "+edit.text, session.Program(), session.Program().Diagnostics())
      }
      want := 1
      if c.whole {
        want = len(session.Program().TSProgram.SourceFiles())
      }
      if checked := session.Program().CheckedFiles(); checked != want {
        t.Fatalf("checked %d files, want %d", checked, want)
      }
    })
  }
}
