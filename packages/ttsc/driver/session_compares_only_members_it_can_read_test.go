package driver

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
)

// TestSessionComparesOnlyMembersItCanRead verifies which edits a large batch
// counts as replacements.
//
// A batch that replaces many files builds one new generation instead of copying
// the Program for each. An edit that names no member replaces nothing, while a
// member that can no longer be read is certainly not as it was parsed.
//
//  1. Plan a batch of one edit more than the budget, first for names the Program
//     does not hold and then for one member among them, unchanged and removed.
//  2. Require a plan that replaces only the removed member.
//  3. Renew a session whose Program recorded no input: it keeps nothing.
//
// @evidence contracts/testing.md#behavioral-verification The production plan reads a real session's disk and answers per edit.
// @evidence contracts/testing.md#independent-expectations The test alone removes the file, so it knows which member differs.
// @evidence contracts/testing.md#distinguishing-cases One index holds a member that is present and then removed; every other index names no member.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one project in memory.
func TestSessionComparesOnlyMembersItCanRead(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  path := write("src/index.ts", "export const value = 1;\n")
  session := newIncrementalSession(t, root)
  defer session.Close()
  edits := make([]SessionEdit, MaxBatchReplacements+1)
  members := make([]*ast.SourceFile, len(edits))
  planned := func() (replaced []int, rebuild bool) {
    changes, rebuild := session.planReplacements(edits, members)
    if len(changes) != len(edits) {
      t.Fatalf("the plan names %d of %d edits", len(changes), len(edits))
    }
    for index, changed := range changes {
      if changed {
        replaced = append(replaced, index)
      }
    }
    return replaced, rebuild
  }
  if replaced, rebuild := planned(); len(replaced) != 0 || rebuild {
    t.Errorf("edits of no member replace %v, %v", replaced, rebuild)
  }
  members[7] = session.Program().SourceFile(path)
  if members[7] == nil {
    t.Fatal("missing index.ts")
  }
  if replaced, rebuild := planned(); len(replaced) != 0 || rebuild {
    t.Errorf("an unchanged member is replaced: %v, %v", replaced, rebuild)
  }
  memoryDisk(root).remove(path)
  if replaced, rebuild := planned(); len(replaced) != 1 || replaced[0] != 7 || rebuild {
    t.Errorf("a removed member is planned as %v, %v", replaced, rebuild)
  }

  bare := &Session{overlay: NewOverlayFS(residentDisk(root)), prog: &Program{}}
  bare.renew()
  if bare.prog.inputObserver != nil || bare.prog.replacedInputs != nil {
    t.Error("a renewal invented a record")
  }
}
