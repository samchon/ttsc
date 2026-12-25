package main

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestServeSessionTracksDiamondProjectReferencesOnce verifies the config
// traversal visits a config that two references lead to one time.
//
// Root references left and right, which both reference shared. Every request
// lists the roots of each visited config, so a second visit is repeated work.
// This fixture contains no reference cycle.
//
//  1. Open a session over a diamond of project references.
//  2. Assert the traversal lists each of the four configs once and hash-tracks the shared one.
//  3. Assert an untouched snapshot reports unchanged.
//
// @evidence contracts/testing.md#behavioral-verification Constructing a session over a root-to-left/right-to-shared diamond of project references terminates, its config traversal lists every config once, the shared config hash is tracked, and a following untouched snapshot reports unchanged.
// @evidence contracts/testing.md#independent-expectations The expectations are literal: parsedConfigs over the session's Program must list the four authored tsconfig.json paths, root, left, right and shared, each one time. The slash-form path of shared/tsconfig.json must be a key of the config hashes, the first snapshot must succeed, and a second untouched snapshot must be mode unchanged with no dump and changed false.
// @evidence contracts/testing.md#distinguishing-cases Two references lead to the shared config, so a traversal that does not remember its visits lists it twice, and one that stops below the first level lists it not at all.
// @evidence contracts/testing.md#execution-ownership TestServeSessionTracksDiamondProjectReferencesOnce is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation and completes its graph projection with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeSessionTracksDiamondProjectReferencesOnce(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "files": ["src/index.ts"],
  "references": [{ "path": "./left" }, { "path": "./right" }]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "index.ts"), "export const root = 1;\n")
  for _, side := range []string{"left", "right"} {
    writeGraphFile(t, filepath.Join(root, side, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "composite": true },
  "files": ["src/index.ts"],
  "references": [{ "path": "../shared" }]
}`)
    writeGraphFile(t, filepath.Join(root, side, "src", "index.ts"), "export const side = 1;\n")
  }
  writeGraphFile(t, filepath.Join(root, "shared", "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "composite": true },
  "files": ["src/index.ts"]
}`)
  writeGraphFile(t, filepath.Join(root, "shared", "src", "index.ts"), "export const shared = 1;\n")

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  configs, err := parsedConfigs(session.compiler.Program())
  if err != nil {
    t.Fatal(err)
  }
  visited := []string{}
  for _, config := range configs {
    visited = append(visited, string(config.ConfigName()))
  }
  expected := []string{}
  for _, folder := range []string{"", "left", "right", "shared"} {
    expected = append(expected, filepath.ToSlash(filepath.Join(root, folder, "tsconfig.json")))
  }
  if !slices.Equal(visited, expected) {
    t.Fatalf("diamond traversal visited %v, want %v", visited, expected)
  }
  sharedConfig := expected[3]
  if _, ok := session.configHashes[sharedConfig]; !ok {
    t.Fatalf("shared diamond config was not tracked: %s; got %#v", sharedConfig, session.configHashes)
  }
  if _, _, _, err := snapshotGraphState(session); err != nil {
    t.Fatal(err)
  }

  dump, mode, changed, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump != nil || mode != "unchanged" || changed {
    t.Fatalf("diamond references churned: dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
}
