package main

import (
  "path/filepath"
  "testing"
)

// TestServeSessionReloadsNewlyResolvedConfigTypes verifies compilerOptions
// `types` entries participate in freshness without any source-level directive.
//
// A `types` package is requested by the config alone, so no triple-slash
// directive or import exists to contribute resolution candidates. Generated
// typeRoots packages appear without touching package.json or the lockfile,
// which would leave the graph permanently blind to them.
//
//  1. Open a session whose config lists absent types package `fixture-types` and
//     whose source names a global type of it.
//  2. Create the package under the configured typeRoots directory.
//  3. Assert the next snapshot is a full reload with that global type.
//
// @evidence contracts/testing.md#behavioral-verification Verifies compilerOptions `types` entries participate in freshness without any source-level directive, and that the reload holds the global type of the created package.
// @evidence contracts/testing.md#independent-expectations The expectation is literal: with compilerOptions.types naming an absent package fixture-types under typeRoots and no directive or import, creating types/fixture-types/index.d.ts must yield mode reload, changed, and the FixtureType node that value's annotation names. The name alone gives the resolver no candidate.
// @evidence contracts/testing.md#distinguishing-cases Open a session whose config lists absent types package `fixture-types`; Create the package under the configured typeRoots directory; Assert the next snapshot is a full reload with its global type.
// @evidence contracts/testing.md#execution-ownership TestServeSessionReloadsNewlyResolvedConfigTypes is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation and completes its graph projection with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeSessionReloadsNewlyResolvedConfigTypes(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "typeRoots": ["./types"], "types": ["fixture-types"] },
  "files": ["src/index.ts"]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "index.ts"), "export const value: FixtureType = { id: 1 };\n")

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if _, _, _, err := snapshotGraphState(session); err != nil {
    t.Fatal(err)
  }

  writeGraphFile(t, filepath.Join(root, "types", "fixture-types", "index.d.ts"), "interface FixtureType { id: number }\n")
  dump, mode, changed, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || mode != "reload" || !changed || !hasDumpNodeAt(*dump, "FixtureType", "types/fixture-types/index.d.ts") {
    t.Fatalf("new config types package = dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
}
