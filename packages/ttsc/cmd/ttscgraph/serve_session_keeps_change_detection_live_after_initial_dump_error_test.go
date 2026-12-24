package main

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestServeSessionKeepsChangeDetectionLiveAfterInitialDumpError verifies a
// rejected first dump still advances the session into its change-detection
// state. The invalid relative cwd is a deterministic path-mapper failure. A
// source edit made while it lasts must reach the first published snapshot,
// which must not be the graph of the program captured before the failure.
//
//  1. Capture the initial program and use a relative project root to force projection failure.
//  2. Edit the source and fail once more, then repair the root and retry without a further edit.
//  3. Require both errors to keep an initial pending change, then an initial dump of the edited source.
//  4. Edit the source again and require an incremental dump of it.
//
// @evidence contracts/testing.md#behavioral-verification When the first dump fails (a relative project root is rejected as not absolute), the session still marks itself initialized and keeps an initial pending change. An edit made before the repair is taken up by the next, also failing, request, and the repaired root publishes that edit as the initial dump. The next edit is an ordinary incremental one.
// @evidence contracts/testing.md#independent-expectations The expectations are literal: both failing snapshots must error with text containing 'project root', return no dump and changed false, leave initialized true and a pending change whose mode is initial. After the repair the mode is initial and the dump holds AfterEdit and not BeforeEdit; after the last edit the mode is incremental and it holds LastEdit and not AfterEdit. The relative root is the deterministic failure injector.
// @evidence contracts/testing.md#distinguishing-cases An edit during the failure separates a session that detects changes from one that retries the program of its start. The retry without a further edit separates a kept pending change from a dropped one, which would answer unchanged.
// @evidence contracts/testing.md#execution-ownership TestServeSessionKeepsChangeDetectionLiveAfterInitialDumpError is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation and completes its graph projection with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeSessionKeepsChangeDetectionLiveAfterInitialDumpError(t *testing.T) {
  root := graphSessionFixture(t)
  compiler, diags, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil {
    t.Fatal(err)
  }
  if compiler == nil {
    t.Fatalf("NewSession returned nil session (diagnostics: %v)", diags)
  }
  session := &graphSession{
    cwd:      root,
    tsconfig: "tsconfig.json",
    compiler: compiler,
  }
  defer session.Close()
  if err := session.captureState(); err != nil {
    t.Fatal(err)
  }
  source := filepath.Join(root, "src", "index.ts")
  session.cwd = "relative-project"
  for _, step := range []string{"first", "edited"} {
    if step == "edited" {
      writeGraphFile(t, source, "export class AfterEdit {}\n")
    }
    dump, _, changed, err := snapshotGraphState(session)
    if err == nil || !strings.Contains(err.Error(), "project root") {
      t.Fatalf("%s dump error = %v, want absolute-root rejection", step, err)
    }
    if dump != nil || changed || !session.initialized || session.pending == nil || session.pending.mode != serveModeInitial {
      t.Fatalf(
        "%s failed state = dump:%v changed:%v initialized:%v pending:%#v",
        step,
        dump != nil,
        changed,
        session.initialized,
        session.pending,
      )
    }
  }

  session.cwd = root
  dump, mode, changed, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || mode != serveModeInitial || !changed || !hasDumpNode(*dump, "AfterEdit") || hasDumpNode(*dump, "BeforeEdit") {
    t.Fatalf("repaired initial dump = dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }

  writeGraphFile(t, source, "export class LastEdit {}\n")
  dump, mode, changed, err = snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || mode != serveModeIncremental || !changed || !hasDumpNode(*dump, "LastEdit") || hasDumpNode(*dump, "AfterEdit") {
    t.Fatalf("edit after the repair = dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
}
