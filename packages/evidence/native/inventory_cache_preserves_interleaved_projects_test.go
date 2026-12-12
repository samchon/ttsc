package evidence

import (
  "testing"
)

/**
 * Verifies per-project two-generation caching keeps interleaved projects warm.
 *
 * A single-Program workspace checks several sibling projects sequentially in
 * one resident process. A single global two-generation cache evicts project one
 * as soon as projects two and three run, collapsing the hit rate to zero on
 * every edit. Scoping generations per project preserves hits for every active
 * project while keeping each project's own retirement and LRU cap intact.
 *
 *  1. Scan files and store source paths across five sibling projects.
 *  2. Edit one file in the first project and run a second cycle for all five.
 *  3. Assert untouched projects and unchanged files reuse cached inventories
 *     and paths, the edited file rescans, per-project retirement still drops
 *     stale entries, and the project cap evicts the oldest project.
 *
 * @evidence contracts/testing.md#behavioral-verification newTypeScriptInventoryCacheWithLimit drives beginProjectCycle, scanForProject, storeSourcePath and lookupSourcePath across five interleaved project roots; unchanged files across all five projects must return identical *artifactInventory pointers and cached source paths on cycle two, the edited file in project one must return a new inventory with its updated unit, retiring project one twice must drop only project one's entry, and inserting a third project into a limit-two cache must evict the least-recently-used project.
 * @evidence contracts/testing.md#independent-expectations Per-project isolation and two-generation retention are derived from the single-Program multi-project workspace contract: sibling projects must not evict each other during round-robin cycles while edited files and stale entries within a project must still invalidate and retire.
 * @evidence contracts/testing.md#distinguishing-cases Five interleaved projects (exceeding two global generations) separate per-project buckets from a global two-generation cache; an edited file distinguishes pointer-bound invalidation from stale reuse; two idle retirements on one project plus a limit-two LRU check verify bounded retention.
 * @evidence contracts/testing.md#execution-ownership TestInventoryCachePreservesInterleavedProjects is a Go unit entry in packages/evidence/native; it parses in-memory TypeScript sources through the shim parser and exercises typeScriptInventoryCache directly with no filesystem or product host.
 */
func TestInventoryCachePreservesInterleavedProjects(t *testing.T) {
  cache := newTypeScriptInventoryCache()
  projects := []string{"/ws/human", "/ws/render", "/ws/ingest", "/ws/engine", "/ws/interface"}
  keepAddr := populationBase{}.addressOf("src/keep.ts")
  editAddr := populationBase{}.addressOf("src/edit.ts")
  mainAddr := populationBase{}.addressOf("src/main.ts")

  humanKeep := parseTestSource(t, "/ws/human/src/keep.ts", "export interface IKeep {}\n")
  humanEditBefore := parseTestSource(t, "/ws/human/src/edit.ts", "export interface IBefore {}\n")
  humanEditAfter := parseTestSource(t, "/ws/human/src/edit.ts", "export interface IAfter {}\n")
  renderFile := parseTestSource(t, "/ws/render/src/main.ts", "export interface IRender {}\n")
  ingestFile := parseTestSource(t, "/ws/ingest/src/main.ts", "export interface IIngest {}\n")
  engineFile := parseTestSource(t, "/ws/engine/src/main.ts", "export interface IEngine {}\n")
  ifaceFile := parseTestSource(t, "/ws/interface/src/main.ts", "export interface IIface {}\n")

  // Cycle 1 across all five projects.
  cache.beginProjectCycle(projects[0])
  humanKeepFirst := cache.scanForProject(projects[0], keepAddr, humanKeep)
  humanEditFirst := cache.scanForProject(projects[0], editAddr, humanEditBefore)
  cache.storeSourcePath(projects[0], humanKeep, "/ws/human/src", "/ws/human/src", "/ws/human/src/keep.ts")

  cache.beginProjectCycle(projects[1])
  renderFirst := cache.scanForProject(projects[1], mainAddr, renderFile)
  cache.storeSourcePath(projects[1], renderFile, "/ws/render/src", "/ws/render/src", "/ws/render/src/main.ts")

  cache.beginProjectCycle(projects[2])
  ingestFirst := cache.scanForProject(projects[2], mainAddr, ingestFile)
  cache.storeSourcePath(projects[2], ingestFile, "/ws/ingest/src", "/ws/ingest/src", "/ws/ingest/src/main.ts")

  cache.beginProjectCycle(projects[3])
  engineFirst := cache.scanForProject(projects[3], mainAddr, engineFile)
  cache.storeSourcePath(projects[3], engineFile, "/ws/engine/src", "/ws/engine/src", "/ws/engine/src/main.ts")

  cache.beginProjectCycle(projects[4])
  ifaceFirst := cache.scanForProject(projects[4], mainAddr, ifaceFile)
  cache.storeSourcePath(projects[4], ifaceFile, "/ws/interface/src", "/ws/interface/src", "/ws/interface/src/main.ts")

  // Cycle 2: edit one file in human, then check all five projects again.
  cache.beginProjectCycle(projects[0])
  if got := cache.scanForProject(projects[0], keepAddr, humanKeep); got != humanKeepFirst {
    t.Fatal("human unchanged file missed after four sibling projects ran")
  }
  if resolved, hit := cache.lookupSourcePath(projects[0], humanKeep, "/ws/human/src", "/ws/human/src"); !hit || resolved != "/ws/human/src/keep.ts" {
    t.Fatalf("human unchanged source path missed: hit=%v resolved=%q", hit, resolved)
  }
  if _, hit := cache.lookupSourcePath(projects[0], humanKeep, "/ws/human/src", "/ws/human/retargeted"); hit {
    t.Fatal("source path hit despite changed physical directory")
  }
  humanEditSecond := cache.scanForProject(projects[0], editAddr, humanEditAfter)
  if humanEditSecond == humanEditFirst {
    t.Fatal("edited file reused prior inventory pointer")
  }
  if len(humanEditSecond.Units) != 1 || humanEditSecond.Units[0].Target != "IAfter" {
    t.Fatalf("edited file did not materialize new unit: %+v", humanEditSecond.Units)
  }

  cache.beginProjectCycle(projects[1])
  if got := cache.scanForProject(projects[1], mainAddr, renderFile); got != renderFirst {
    t.Fatal("render unchanged file missed after sibling project cycles")
  }
  if resolved, hit := cache.lookupSourcePath(projects[1], renderFile, "/ws/render/src", "/ws/render/src"); !hit || resolved != "/ws/render/src/main.ts" {
    t.Fatalf("render cached source path missed: hit=%v resolved=%q", hit, resolved)
  }

  cache.beginProjectCycle(projects[2])
  if got := cache.scanForProject(projects[2], mainAddr, ingestFile); got != ingestFirst {
    t.Fatal("ingest unchanged file missed after sibling project cycles")
  }

  cache.beginProjectCycle(projects[3])
  if got := cache.scanForProject(projects[3], mainAddr, engineFile); got != engineFirst {
    t.Fatal("engine unchanged file missed after sibling project cycles")
  }

  cache.beginProjectCycle(projects[4])
  if got := cache.scanForProject(projects[4], mainAddr, ifaceFile); got != ifaceFirst {
    t.Fatal("interface unchanged file missed after sibling project cycles")
  }

  // Two idle cycles on human retire human's stale entries without affecting render.
  cache.beginProjectCycle(projects[0])
  cache.beginProjectCycle(projects[0])
  if dropped := cache.scanForProject(projects[0], keepAddr, humanKeep); dropped == humanKeepFirst {
    t.Fatal("human entry survived two idle cycles of its own project")
  }
  if got := cache.scanForProject(projects[1], mainAddr, renderFile); got != renderFirst {
    t.Fatal("retiring human evicted render's live entry")
  }

  // Bounded project LRU evicts the oldest project when exceeding limit.
  bounded := newTypeScriptInventoryCacheWithLimit(2)
  bounded.beginProjectCycle("/p1")
  p1First := bounded.scanForProject("/p1", mainAddr, renderFile)
  bounded.beginProjectCycle("/p2")
  p2First := bounded.scanForProject("/p2", mainAddr, ingestFile)
  bounded.beginProjectCycle("/p3")
  _ = bounded.scanForProject("/p3", mainAddr, engineFile)
  if got := bounded.scanForProject("/p2", mainAddr, ingestFile); got != p2First {
    t.Fatal("more recently used project was evicted before oldest project")
  }
  if got := bounded.scanForProject("/p1", mainAddr, renderFile); got == p1First {
    t.Fatal("least-recently-used project was not evicted past project limit")
  }
}
