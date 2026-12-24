package main

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// TestServeSessionReloadsRootFileSet checks reported reloads after include-glob
// addition and deletion, with the added name present and deleted name absent,
// and that a reload parses only the files the session had not parsed.
//
// A one-file UpdateProgram cannot add or remove config roots. The session must
// re-evaluate the tsconfig file set before source hashing and reload whenever
// that set changes. Every added file used to parse the whole project again
// (samchon/ttsc#2218).
//
// 1. Add `AddedRoot` under an included directory and assert reload plus presence.
// 2. Require one parsed file for that reload.
// 3. Delete the original `BeforeEdit` root.
// 4. Assert another reload removes the deleted declaration and parses nothing.
//
// @evidence contracts/testing.md#behavioral-verification Adding src/added.ts reports reload with AddedRoot; deleting src/index.ts reports reload without BeforeEdit. The compiler's own parse counter reports the work of each reload.
// @evidence contracts/testing.md#independent-expectations The expectations are literal over an include-based fixture: creating src/added.ts must give mode reload, changed, with a node named AddedRoot and one parsed file; deleting src/index.ts must give another mode reload, changed, whose dump no longer contains BeforeEdit, and no parsed file. A session that kept stale roots would report incremental or unchanged.
// @evidence contracts/testing.md#distinguishing-cases The first load parses the root and the library, an added root is the only new parse, and a deletion leaves nothing to parse.
// @evidence contracts/testing.md#execution-ownership TestServeSessionReloadsRootFileSet is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation and completes its graph projection with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeSessionReloadsRootFileSet(t *testing.T) {
  runAlone(t)
  libraryfixture.ParseOwn(t)
  root := graphSessionFixture(t)
  session, err := newGraphSessionWithArtifacts(root, "tsconfig.json", nil, driver.LoadProgramOptions{CountParses: true})
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if _, _, _, err := snapshotGraphState(session); err != nil {
    t.Fatal(err)
  }
  if parses := session.compiler.Program().ParsedFiles(); parses < 2 {
    t.Fatalf("the first load parsed %d files, want the root and the default library", parses)
  }

  added := filepath.Join(root, "src", "added.ts")
  if err := os.WriteFile(added, []byte("export class AddedRoot {}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  dump, mode, changed, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || mode != "reload" || !changed || !hasDumpNode(*dump, "AddedRoot") {
    t.Fatalf("added root was not reloaded: dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
  if parses := session.compiler.Program().ParsedFiles(); parses != 1 {
    t.Fatalf("the reload for one added root parsed %d files", parses)
  }

  if err := os.Remove(filepath.Join(root, "src", "index.ts")); err != nil {
    t.Fatal(err)
  }
  dump, mode, changed, err = snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || mode != "reload" || !changed || hasDumpNode(*dump, "BeforeEdit") {
    t.Fatalf("deleted root remained in graph: dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
  if parses := session.compiler.Program().ParsedFiles(); parses != 0 {
    t.Fatalf("the reload for a deleted root parsed %d files", parses)
  }
}
