package driver

import (
  "fmt"
  "testing"
)

// TestSessionBoundsBatchReplacements verifies that a burst of body edits
// stops copying the whole Program for each member (samchon/ttsc#3076).
//
//  1. Load independent modules and keep an untouched tree.
//  2. Mix 64 changes with equal saves and repetitions without a reload.
//  3. Change every module and introduce an error in the last one. Require one
//     reconstruction, one checker, the same untouched tree and the cold report.
//  4. Repair the error with one incremental edit.
//
// @evidence contracts/testing.md#behavioral-verification A Session applies final overlay texts and reports its loads, checker acquisitions and diagnostics.
// @evidence contracts/testing.md#independent-expectations Only the boolean assignment violates the declared number type. A separate cold Program checks the entire report.
// @evidence contracts/testing.md#distinguishing-cases The same paths carry 64 changes, twice as many changes and a single repair. Equal saves and repetitions must leave room for actual changes.
// @evidence contracts/testing.md#execution-ownership The in-process Session uses a test-owned memory disk and closes on return.
func TestSessionBoundsBatchReplacements(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  kept := write("src/kept.ts", "export const kept = 0;\n")
  edit := func(index int, value string) SessionEdit {
    text := "export const value: number = " + value + ";\n"
    return SessionEdit{Path: write(fmt.Sprintf("src/member%d.ts", index), text), Content: text}
  }
  const count = 128
  for index := range count {
    edit(index, "0")
  }
  session := newIncrementalSession(t, root)
  defer session.Close()
  original := session.sourceFile(kept)
  assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())
  var batch []SessionEdit
  for index := range count / 2 {
    changed := edit(index, "1")
    batch = append(batch, edit(index+count/2, "0"), changed, changed)
  }
  if updates, loads := session.ApplyAll(batch); updates != len(batch) || loads != 0 || session.checkerLeases != 1 {
    t.Fatalf("mixed updates=%d loads=%d checkers=%d", updates, loads, session.checkerLeases)
  }
  batch = batch[:0]
  for index := range count - 1 {
    batch = append(batch, edit(index, "2"))
  }
  batch = append(batch, edit(count-1, "false"))
  updates, loads := session.ApplyAll(batch)
  if loads != 1 {
    t.Fatalf("driver burst loads=%d, want 1", loads)
  }
  if updates != count-1 || session.checkerLeases != 2 || original == nil || session.sourceFile(kept) != original {
    t.Fatalf("burst updates=%d checkers=%d kept=%p, want %p", updates, session.checkerLeases, session.sourceFile(kept), original)
  }
  report := session.Program().Diagnostics()
  if !containsCode(report, 2322) {
    t.Fatalf("missing assignment error: %v", report)
  }
  assertMatchesCold(t, root, "burst", session.Program(), report)
  repair := edit(count-1, "3")
  if !session.Apply(repair.Path, repair.Content) || len(session.Program().Diagnostics()) != 0 {
    t.Fatal("the incremental repair did not clear the error")
  }
}
