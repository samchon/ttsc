package main

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestServeSessionReloadsSourceDeletedDuringLoad verifies a program source
// that vanishes between compiler load and state capture is still detected.
//
// The imported helper is not a configured root. When its native stat reports
// missing, captureState retains a hash of its resident text so the next source
// check can observe deletion. This fixture requires reload and helper's absence;
// it does not establish every resolution input or all graph facts.
//
//  1. Load a session whose root imports `helper.ts`.
//  2. Delete `helper.ts` before capturing the freshness state.
//  3. Assert the next snapshot reloads and drops the deleted declaration.
//
// @evidence contracts/testing.md#behavioral-verification Verifies a program source that vanishes between compiler load and state capture is still detected.
// @evidence contracts/testing.md#independent-expectations The expectation is literal: a source deleted after the compiler session loaded but before state capture must make the next snapshot mode reload, changed, with a dump that no longer contains the helper node. The fixture deletes helper.ts between driver.NewSession and captureState to inject the race.
// @evidence contracts/testing.md#distinguishing-cases Load a session whose root imports `helper.ts`; Delete `helper.ts` before capturing the freshness state; Assert the next snapshot reloads and drops the deleted declaration.
// @evidence contracts/testing.md#execution-ownership TestServeSessionReloadsSourceDeletedDuringLoad is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation and completes its graph projection with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeSessionReloadsSourceDeletedDuringLoad(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs" },
  "files": ["src/index.ts"]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "index.ts"), "import { helper } from './helper';\nexport function main(): void { helper(); }\n")
  writeGraphFile(t, filepath.Join(root, "src", "helper.ts"), "export function helper(): void {}\n")

  compiler, diags, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil {
    t.Fatal(err)
  }
  if compiler == nil {
    t.Fatalf("NewSession returned nil session (diagnostics: %v)", diags)
  }
  session := &graphSession{
    cwd:         root,
    tsconfig:    "tsconfig.json",
    compiler:    compiler,
    initialized: true,
  }
  defer session.Close()
  if compiler.Program().SourceFile(filepath.Join(root, "src", "helper.ts")) == nil {
    t.Fatal("the initial resident program omitted helper.ts before deletion")
  }
  if err := os.Remove(filepath.Join(root, "src", "helper.ts")); err != nil {
    t.Fatal(err)
  }
  if err := session.captureState(); err != nil {
    t.Fatal(err)
  }

  dump, mode, changed, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || mode != "reload" || !changed || hasDumpNode(*dump, "helper") {
    t.Fatalf("deleted-during-load source survived: dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
}
