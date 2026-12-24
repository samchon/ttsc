package driver

import (
  "fmt"
  "testing"
)

// TestSessionBodyEditsKeepInternalDeclarationSignatures verifies body-only
// edits under stripInternal recheck only the edited files, however many are
// compared at once.
//
// Upstream's parallel work group starts each queued function at once. The
// resident host queued the previous generation's declaration signatures before
// lifting stripInternal, so a worker that started early hashed a declaration
// without its @internal members, and the edit looked like a declaration change
// that rechecked the importers.
//
//  1. Load files that each export an @internal constant and a function, and an
//     importer of each, with stripInternal on.
//  2. Change every function's body in one batch, keeping each declaration.
//  3. Require the cold load's report and that only the edited files were
//     checked, over several batches.
//
// @evidence contracts/testing.md#behavioral-verification A real Session answers each batch and reports the files it checked.
// @evidence contracts/testing.md#independent-expectations A body edit keeps every declaration, so the edited files alone are checked; the cold load is the oracle for the report.
// @evidence contracts/testing.md#distinguishing-cases Every edited file has an @internal export the stripped declaration omits, so a signature computed without it differs.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory project; the Session is closed.
func TestSessionBodyEditsKeepInternalDeclarationSignatures(t *testing.T) {
  t.Parallel()
  const count = 64
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"stripInternal":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
  source := func(index, body int) string {
    return fmt.Sprintf("/** @internal */\nexport const hidden%d = 1;\nexport function value%d(): number { return %d; }\n", index, index, body)
  }
  for index := range count {
    write(fmt.Sprintf("src/value%d.ts", index), source(index, 0))
    write(fmt.Sprintf("src/reader%d.ts", index), fmt.Sprintf("import { value%d } from \"./value%d\";\nexport const read%d: number = value%d();\n", index, index, index, index))
  }
  session := newIncrementalSession(t, root)
  defer session.Close()
  assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())
  for body := 1; body <= 4; body++ {
    edits := make([]SessionEdit, count)
    for index := range count {
      text := source(index, body)
      edits[index] = SessionEdit{Path: write(fmt.Sprintf("src/value%d.ts", index), text), Content: text}
    }
    if _, loads := session.ApplyAll(edits); loads != 0 {
      t.Fatalf("batch %d reloaded the Program %d times", body, loads)
    }
    label := fmt.Sprintf("batch %d", body)
    assertMatchesCold(t, root, label, session.Program(), session.Program().Diagnostics())
    if checked := session.Program().CheckedFiles(); checked != count {
      t.Fatalf("%s checked %d files, want the %d edited ones", label, checked, count)
    }
  }
}
