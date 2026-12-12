package evidence

import (
  "path/filepath"
  "testing"
)

/**
 * Verifies disk-loaded TypeScript sources reuse parsed inventories across cycles.
 *
 * Installed-package and rooted TypeScript references load files from disk via
 * `typeScriptLoader.parse`. Caching parsed inventories by parse options,
 * identity and SHA-256 content digest avoids re-running `ParseSourceFile` and
 * inventory scanning on unchanged disk files across watch cycles while still
 * observing reads and invalidating on edits.
 *
 *  1. Load two disk TypeScript files through a fresh typeScriptLoader in cycle 1.
 *  2. Load the same unchanged files through a second fresh typeScriptLoader and
 *     assert identical inventory pointers and observed ReadFile counts.
 *  3. Edit one file on disk and verify only the edited file reparses with its
 *     new exported unit while the untouched file still hits the cache.
 *
 * @evidence contracts/testing.md#behavioral-verification Three fresh typeScriptLoader instances load api/a.ts and api/b.ts through an observing reader; unchanged cycle two must return identical *artifactInventory pointers while incrementing ReadFile counts, and editing api/a.ts in cycle three must return a new inventory with unit IAfter while api/b.ts keeps its cached pointer.
 * @evidence contracts/testing.md#independent-expectations Content-addressed disk caching must preserve raw ProjectInputReader observations, reuse immutable inventories for identical bytes, and invalidate immediately when disk bytes change.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged cycle two (pointer equality) contrasts with edited api/a.ts in cycle three (pointer inequality and new unit IAfter) beside unchanged api/b.ts (still pointer-equal).
 * @evidence contracts/testing.md#execution-ownership TestDiskTypeScriptCacheReusesUnchangedSourcesAcrossCycles is a Go unit entry in packages/evidence/native using t.TempDir files and typeScriptLoader directly without starting a compiler host or subprocess.
 */
func TestDiskTypeScriptCacheReusesUnchangedSourcesAcrossCycles(t *testing.T) {
  root := linkedPopulationWorkspace(t)
  aPath := filepath.Join(root, "api", "a.ts")
  bPath := filepath.Join(root, "api", "b.ts")
  writeMarkdownCaptureFiles(t, root, map[string]string{
    "api/a.ts": "export interface IBefore { id: string; }\n",
    "api/b.ts": "export interface IStable { ok: boolean; }\n",
  })

  reader := &markdownCaptureReader{}
  inputs := evidenceInputReader{host: reader}

  // Cycle 1: cold disk parse.
  firstLoader := newTypeScriptLoader(root, nil, inputs)
  aFirst := firstLoader.inventory("api/a.ts")
  bFirst := firstLoader.inventory("api/b.ts")
  if aFirst == nil || bFirst == nil {
    t.Fatalf("cycle 1 disk parse failed: a=%v b=%v", aFirst, bFirst)
  }

  // Cycle 2: fresh loader, unchanged disk bytes -> cache hit while ReadFile still runs.
  secondLoader := newTypeScriptLoader(root, nil, inputs)
  aSecond := secondLoader.inventory("api/a.ts")
  bSecond := secondLoader.inventory("api/b.ts")
  if aSecond != aFirst {
    t.Fatal("unchanged api/a.ts was reparsed instead of reusing cached disk inventory")
  }
  if bSecond != bFirst {
    t.Fatal("unchanged api/b.ts was reparsed instead of reusing cached disk inventory")
  }
  if reader.reads[aPath] != 2 || reader.reads[bPath] != 2 {
    t.Fatalf("expected reader to observe both cycles, got a=%d b=%d", reader.reads[aPath], reader.reads[bPath])
  }

  // Cycle 3: edit api/a.ts -> api/a.ts invalidates, api/b.ts stays cached.
  writeMarkdownCaptureFiles(t, root, map[string]string{
    "api/a.ts": "export interface IAfter { id: number; }\n",
  })
  thirdLoader := newTypeScriptLoader(root, nil, inputs)
  aThird := thirdLoader.inventory("api/a.ts")
  bThird := thirdLoader.inventory("api/b.ts")
  if aThird == nil || aThird == aFirst {
    t.Fatal("edited api/a.ts reused stale disk inventory")
  }
  if len(aThird.Units) < 1 || aThird.Units[0].Target != "IAfter" {
    t.Fatalf("edited api/a.ts did not materialize updated unit: %+v", aThird.Units)
  }
  if bThird != bFirst {
    t.Fatal("unchanged api/b.ts missed after editing api/a.ts")
  }
}
