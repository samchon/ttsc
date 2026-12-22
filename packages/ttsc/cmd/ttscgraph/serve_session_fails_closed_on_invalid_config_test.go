package main

import (
  "os"
  "path/filepath"
  "testing"
)

// TestServeSessionFailsClosedOnInvalidConfig verifies a broken project config
// never falls back to the last valid graph and recovers after the config is fixed.
//
// Returning stale compiler facts is worse than returning an MCP error. A config
// parse failure must therefore suppress the dump while preserving enough
// session state to retry the reload on the next request.
//
// 1. Build a valid initial graph, then replace tsconfig.json with invalid JSON.
// 2. Assert snapshot fails with no dump instead of serving the cached graph.
// 3. Restore a valid config and assert the next request reloads successfully.
//
// @evidence contracts/testing.md#behavioral-verification Verifies a broken project config never falls back to the last valid graph and recovers after the config is fixed.
// @evidence contracts/testing.md#independent-expectations The expectations are literal: with tsconfig.json replaced by invalid JSON the snapshot must return an error with no dump and changed false (no stale graph), and after the valid config is restored the next snapshot must be mode reload, changed, with a dump that still contains the BeforeEdit class from the fixture source.
// @evidence contracts/testing.md#distinguishing-cases Build a valid initial graph, then replace tsconfig.json with invalid JSON; Assert snapshot fails with no dump instead of serving the cached graph; Restore a valid config and assert the next request reloads successfully.
// @evidence contracts/testing.md#execution-ownership TestServeSessionFailsClosedOnInvalidConfig is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation and completes its graph projection with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeSessionFailsClosedOnInvalidConfig(t *testing.T) {
  root := graphSessionFixture(t)
  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if _, _, _, err := snapshotGraphState(session); err != nil {
    t.Fatal(err)
  }

  config := filepath.Join(root, "tsconfig.json")
  if err := os.WriteFile(config, []byte("{ invalid"), 0o644); err != nil {
    t.Fatal(err)
  }
  dump, _, changed, err := snapshotGraphState(session)
  if err == nil || dump != nil || changed {
    t.Fatalf("invalid config must fail closed: dump:%v changed:%v err:%v", dump != nil, changed, err)
  }

  valid := `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"target":"ES2022","module":"commonjs","strict":true},"include":["src"]}`
  if err := os.WriteFile(config, []byte(valid), 0o644); err != nil {
    t.Fatal(err)
  }
  dump, mode, changed, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || mode != "reload" || !changed || !hasDumpNode(*dump, "BeforeEdit") {
    t.Fatalf("fixed config did not recover: dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
}
