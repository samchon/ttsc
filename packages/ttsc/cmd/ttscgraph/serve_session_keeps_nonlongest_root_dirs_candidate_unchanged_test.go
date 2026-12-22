package main

import (
  "path/filepath"
  "testing"
)

// TestServeSessionKeepsNonLongestRootDirsCandidateUnchanged verifies rootDirs
// starts from TypeScript-Go's longest matching source root.
//
// The containing source lies under both src and src/generated. Only the
// longest root makes out/views/template a peer candidate; out/generated/views
// comes from the shorter root and is never tried by this resolution.
//
// 1. Load a source under overlapping src and src/generated roots with out as a peer root.
// 2. Create the shorter-root candidate, then the valid peer-root candidate.
// 3. Require no change for the nonselected root and a reload containing rootDirsWinner for the selected peer.
//
// @evidence contracts/testing.md#behavioral-verification With rootDirs src, src/generated and out, creating a candidate reachable only from the shorter src root leaves a resident session unchanged, while creating the candidate under the peer of the longest matching root reloads it with the new rootDirsWinner node.
// @evidence contracts/testing.md#independent-expectations The expected outcomes follow from TypeScript-Go's rule that rootDirs resolution starts from the longest matching root (src/generated): creating out/generated/views/template.ts must be unchanged with no dump, and creating src/views/template.ts, the higher-priority peer of out/views/template.js, must be mode reload with a node named rootDirsWinner.
// @evidence contracts/testing.md#distinguishing-cases Load a source under overlapping src and src/generated roots with out as a peer root. Create the shorter-root candidate, then the valid peer-root candidate. Require no change for the nonselected root and a reload containing rootDirsWinner for the selected peer.
// @evidence contracts/testing.md#execution-ownership TestServeSessionKeepsNonLongestRootDirsCandidateUnchanged is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation and completes its graph projection with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeSessionKeepsNonLongestRootDirsCandidateUnchanged(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "lib": ["es5"],
    "skipLibCheck": true,
    "allowJs": true,
    "module": "commonjs",
    "rootDirs": ["src", "src/generated", "out"],
    "target": "ES2022"
  },
  "files": ["src/generated/views/main.ts"]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "generated", "views", "main.ts"), "import { winner } from './template';\nexport function main(): void { winner(); }\n")
  writeGraphFile(t, filepath.Join(root, "out", "views", "template.js"), "export function winner() {}\n")

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if _, _, _, err := snapshotGraphState(session); err != nil {
    t.Fatal(err)
  }

  writeGraphFile(t, filepath.Join(root, "out", "generated", "views", "template.ts"), "export function winner(): void {}\n")
  dump, mode, changed, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump != nil || mode != serveModeUnchanged || changed {
    t.Fatalf("non-longest rootDirs candidate = dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }

  writeGraphFile(t, filepath.Join(root, "src", "views", "template.ts"), "export function winner(): void {}\nexport function rootDirsWinner(): void {}\n")
  dump, mode, changed, err = snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || mode != serveModeReload || !changed || !hasDumpNode(*dump, "rootDirsWinner") {
    t.Fatalf("longest-root peer candidate = dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
}
