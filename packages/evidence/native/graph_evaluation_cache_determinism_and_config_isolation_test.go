package evidence

import (
  "encoding/json"
  "io/fs"
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

type countingWalkReader struct {
  rule.ProjectInputReader
  walks int
}

func (reader *countingWalkReader) WalkDir(name string, visit fs.WalkDirFunc) error {
  reader.walks++
  return reader.ProjectInputReader.WalkDir(name, visit)
}

/**
 * Verifies deterministic evaluation digests, per-tsconfig cache isolation and
 * canonical rooted glob-set keys.
 *
 *  1. Compare `graphEvaluationDigest` for reordered and duplicated `preDiagnostics` and verify `unreadableTypeScriptTags` returns sorted order across multiple files.
 *  2. Alternate two `tsconfig` identities sharing one `PhysicalProjectRoot` and require zero cache thrashing in `graphEvaluations` and `typeScriptInventories`.
 *  3. Request two rooted references with equivalent patterns (`./src/**` and `src/**`) and require a single directory walk.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises graphEvaluationDigest, unreadableTypeScriptTags, graphRule.Check with two PhysicalConfigPath identities sharing one root, and rootedEntries with equivalent glob spellings.
 * @evidence contracts/testing.md#independent-expectations Equal canonical diagnostic sets must hash identically regardless of arrival order; alternating distinct tsconfig projects sharing one directory must not evict each other's evaluation or inventory generations; equivalent glob spellings must produce one walk.
 * @evidence contracts/testing.md#distinguishing-cases Permuted/duplicated preDiagnostics vs distinct severity; two configs sharing one root directory alternating twice; `./src/**` beside `src/**` on a rooted reference.
 * @evidence contracts/testing.md#execution-ownership TestGraphEvaluationCacheDeterminismAndConfigIsolation runs in process over in-memory projects and sources without spawning external tools or touching the workspace.
 */
func TestGraphEvaluationCacheDeterminismAndConfigIsolation(t *testing.T) {
  t.Run("graphEvaluationDigest ignores preDiagnostics order and duplicates", func(t *testing.T) {
    a := graphDiagnostic{Message: "Unreadable @evidence at src/a.ts:1", Severity: rule.SeverityError}
    b := graphDiagnostic{Message: "Unreadable @evidence at src/b.ts:1", Severity: rule.SeverityWarn}
    bErr := graphDiagnostic{Message: "Unreadable @evidence at src/b.ts:1", Severity: rule.SeverityError}
    first := graphEvaluationDigest("/repo", rule.SeverityError, json.RawMessage(`{}`), graphDiagnostics{a, b}, graphInventories{})
    reordered := graphEvaluationDigest("/repo", rule.SeverityError, json.RawMessage(`{}`), graphDiagnostics{b, a, a}, graphInventories{})
    if first != reordered {
      t.Fatalf("graphEvaluationDigest changed on reordered/duplicate preDiagnostics")
    }
    stronger := graphEvaluationDigest("/repo", rule.SeverityError, json.RawMessage(`{}`), graphDiagnostics{a, bErr}, graphInventories{})
    if first == stronger {
      t.Fatalf("graphEvaluationDigest ignored stronger severity on duplicate message")
    }

    inventories := map[string]*artifactInventory{
      "src/c.ts": {Unreadable: []string{"Unreadable c"}},
      "src/a.ts": {Unreadable: []string{"Unreadable a"}},
      "src/b.ts": {Unreadable: []string{"Unreadable b"}},
    }
    governed := map[string]bool{"src/a.ts": true, "src/b.ts": true, "src/c.ts": true}
    config := decodeInventoryConfig(t, "/repo", `{"claims":[{"type":"typescript","files":["src/**"],"reference":{"type":"markdown","files":["docs/**"]}}]}`)
    resolveGraphSeverities(&config, rule.SeverityError)
    want := []string{"Unreadable a", "Unreadable b", "Unreadable c"}
    for range 16 {
      got := problemMessages(unreadableTypeScriptTags(inventories, governed, config))
      if !slices.Equal(got, want) {
        t.Fatalf("unreadableTypeScriptTags returned %q, want %q", got, want)
      }
    }
  })

  t.Run("dual tsconfig projects sharing one root keep isolated caches", func(t *testing.T) {
    project := newMemoryProject("", map[string]string{
      "docs/a.md": "## Alpha\n",
      "docs/b.md": "## Beta\n",
      "src/a.ts":  "/** @evidence docs/a.md#alpha Covers alpha. */\nexport interface A {}\n",
      "src/b.ts":  "/** @evidence docs/b.md#beta Covers beta. */\nexport interface B {}\n",
    })
    cfgA := json.RawMessage(`{"claims":[{"type":"typescript","files":["src/a.ts"],"symbol":"type","reference":{"type":"markdown","files":["docs/a.md"],"symbol":"h2"}}]}`)
    cfgB := json.RawMessage(`{"claims":[{"type":"typescript","files":["src/b.ts"],"symbol":"type","reference":{"type":"markdown","files":["docs/b.md"],"symbol":"h2"}}]}`)
    idA := rule.ProjectIdentity{PhysicalProjectRoot: project.root, PhysicalConfigPath: filepath.Join(project.root, "tsconfig.json")}
    idB := rule.ProjectIdentity{PhysicalProjectRoot: project.root, PhysicalConfigPath: filepath.Join(project.root, "tsconfig.test.json")}

    memory := newEvidenceMemory()
    check := func(id rule.ProjectIdentity, options json.RawMessage) {
      t.Helper()
      reporter := &capturedProjectReporter{}
      ctx := rule.NewProjectContext(id, project.sources, nil, rule.SeverityError, options, reporter)
      ctx.Inputs = project.inputs
      graphRule{memory: memory}.Check(ctx)
      assertNoProblems(t, reporter.messages)
    }

    // Warm both configs once.
    check(idA, cfgA)
    check(idB, cfgB)
    keyA := evidenceProjectKey(project.root, idA)
    keyB := evidenceProjectKey(project.root, idB)
    evalA, okA := memory.evaluations.get(keyA)
    evalB, okB := memory.evaluations.get(keyB)
    if !okA || !okB {
      t.Fatalf("expected warmed evaluation entries for both tsconfigs, got okA=%v okB=%v", okA, okB)
    }
    bucketInventory := func(projectKey string, file *shimast.SourceFile) *artifactInventory {
      memory.typescript.mutex.Lock()
      defer memory.typescript.mutex.Unlock()
      bucket := memory.typescript.bucketLocked(projectKey)
      return bucket.live.sources[file]
    }
    invA := bucketInventory(keyA, project.sources[0])
    invB := bucketInventory(keyB, project.sources[1])
    if invA == nil || invB == nil {
      t.Fatalf("expected warmed TypeScript inventories for both tsconfigs")
    }
    // Alternating both configs with unchanged sources must hit both caches.
    check(idA, cfgA)
    check(idB, cfgB)
    evalA2, _ := memory.evaluations.get(keyA)
    evalB2, _ := memory.evaluations.get(keyB)
    if evalA2 != evalA || evalB2 != evalB {
      t.Fatalf("alternating two tsconfigs in one root replaced evaluation cache entries")
    }
    if bucketInventory(keyA, project.sources[0]) != invA || bucketInventory(keyB, project.sources[1]) != invB {
      t.Fatalf("alternating two tsconfigs in one root re-scanned unchanged TypeScript sources")
    }
  })

  t.Run("rootedEntries shares equivalent glob spellings", func(t *testing.T) {
    project := newMemoryProject("", map[string]string{
      "shared/src/api.ts": "export interface Api {}\n",
    })
    counter := &countingWalkReader{ProjectInputReader: project.inputs}
    loader := newTypeScriptLoaderWithSources(project.root, map[string]*artifactInventory{}, []*shimast.SourceFile{}, evidenceInputReader{host: counter})
    base := resolvePopulationBase(project.root, "shared")
    first, err := newGlobSet([]string{"./src/**"})
    if err != nil {
      t.Fatal(err)
    }
    second, err := newGlobSet([]string{"src/**"})
    if err != nil {
      t.Fatal(err)
    }
    p1 := loader.rootedEntries(base, base.Absolute, first)
    p2 := loader.rootedEntries(base, base.Absolute, second)
    if p1 != p2 || counter.walks != 1 {
      t.Fatalf("equivalent rooted glob spellings walked %d times (same=%v), want 1 walk", counter.walks, p1 == p2)
    }
  })
}
