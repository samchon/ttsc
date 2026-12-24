package main

import (
  "maps"
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// TestServeShardsReuseUnaffectedSources verifies a transaction carries the
// shards that moved and no other, whether the session applied an edit to its
// Program or loaded a new one (samchon/ttsc#2667, samchon/ttsc#2668). The owner
// uses declaration-shape comparison to select the edited closure; this unit
// observes the selected files and publication, not declaration output or every
// public type.
//
//  1. Commit a project where one source has a dependent and an unrelated peer.
//  2. Change only the source's private function body and require one extracted
//     source, one upsert, no delete, and one moved manifest entry.
//  3. Create a package.json, which reloads the Program without moving a fact, and
//     require an empty transaction to the same generation.
//  4. Reload once more and require a compact transaction to leave out the manifest
//     and the universe the base has.
//
// @evidence contracts/testing.md#behavioral-verification The resident session answers real edits on disk; the transaction's upserts, deletes, manifest and extracted files are read. The forced declaration output and general public-type equivalence are not independently observed.
// @evidence contracts/testing.md#independent-expectations The expectations are literal over value.ts, a dependent consumer.ts and an unrelated peer: one body is edited, so one shard moves under the key it had; a package.json without a field changes no fact, so nothing moves.
// @evidence contracts/testing.md#distinguishing-cases An edit on the reused Program is contrasted with a reload, and a compact transaction with a complete one.
// @evidence contracts/testing.md#execution-ownership TestServeShardsReuseUnaffectedSources is a Go source-unit entry. snapshotGraphShardState calls the actual prepareShardSnapshot transaction and completes each prepared projection, including fallback, with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeShardsReuseUnaffectedSources(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "include": ["src"]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "value.ts"), "export function value(): number { return 1; }\n")
  writeGraphFile(t, filepath.Join(root, "src", "consumer.ts"), "import { value } from './value';\nexport function consume(): number { return value(); }\n")
  writeGraphFile(t, filepath.Join(root, "src", "unrelated.ts"), "export const unrelated = true;\n")

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  initial, mode, changed, err := snapshotGraphShardState(session)
  if err != nil {
    t.Fatal(err)
  }
  if initial == nil || mode != serveModeInitial || !changed {
    t.Fatalf("initial snapshot = snapshot:%v mode:%q changed:%v", initial != nil, mode, changed)
  }
  valueFile := filepath.Join(root, "src", "value.ts")
  consumerFile := filepath.Join(root, "src", "consumer.ts")
  unrelatedFile := filepath.Join(root, "src", "unrelated.ts")
  valueSource := session.compiler.Program().SourceFile(valueFile)
  consumerSource := session.compiler.Program().SourceFile(consumerFile)
  unrelatedSource := session.compiler.Program().SourceFile(unrelatedFile)
  if valueSource == nil || consumerSource == nil || unrelatedSource == nil {
    t.Fatal("fixture source was absent from resident program")
  }
  valueKeyFile := valueSource.FileName()
  consumerKeyFile := consumerSource.FileName()
  unrelatedKeyFile := unrelatedSource.FileName()
  initialValueKey := session.graphStore.sourceKeys[string(valueKeyFile)]
  initialConsumerKey := session.graphStore.sourceKeys[string(consumerKeyFile)]
  initialUnrelatedKey := session.graphStore.sourceKeys[string(unrelatedKeyFile)]
  if initialValueKey == "" || initialConsumerKey == "" || initialUnrelatedKey == "" {
    t.Fatal("initial generation omitted a fixture source key")
  }
  before := manifestDigests(initial)
  if err := os.WriteFile(valueFile, []byte("export function value(): number { return 2; }\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  delta, mode, changed, err := snapshotGraphShardState(session)
  if err != nil {
    t.Fatal(err)
  }
  if delta == nil || mode != serveModeIncremental || !changed || delta.BaseSequence != initial.Sequence || delta.BaseGeneration != initial.Generation {
    t.Fatalf("incremental coordinates: snapshot=%#v mode=%q changed=%v", delta, mode, changed)
  }
  if keys := upsertedShardKeys(delta); !slices.Equal(keys, []string{initialValueKey}) || len(delta.Deletes) != 0 {
    t.Fatalf("a body edit sent %v and deleted %v, want %s alone", keys, delta.Deletes, initialValueKey)
  }
  after := manifestDigests(delta)
  if after[initialValueKey] == before[initialValueKey] || after[initialValueKey] != delta.Upserts[0].Digest {
    t.Fatalf("the edited shard has digest %s after %s", after[initialValueKey], before[initialValueKey])
  }
  after[initialValueKey] = before[initialValueKey]
  if !maps.Equal(after, before) {
    t.Fatal("a body edit moved another entry of the manifest")
  }
  if len(session.graphStore.extractedFiles) != 1 || session.graphStore.extractedFiles[0] != string(valueKeyFile) {
    t.Fatalf("private body edit extracted %v, want only %s", session.graphStore.extractedFiles, valueKeyFile)
  }

  // A reload and a rebuild hold every shard anew and send what moved.
  writeGraphFile(t, filepath.Join(root, "package.json"), "{}")
  reloaded, mode, changed, err := snapshotGraphShardState(session)
  if err != nil || reloaded == nil || mode != serveModeReload || !changed {
    t.Fatalf("a new package.json: snapshot=%v mode=%q changed=%v error=%v", reloaded != nil, mode, changed, err)
  }
  if len(reloaded.Upserts) != 0 || len(reloaded.Deletes) != 0 || reloaded.Generation != delta.Generation {
    t.Fatalf("a reload without a moved fact sent %v and deleted %v", upsertedShardKeys(reloaded), reloaded.Deletes)
  }

  // A receiver that asks for it is spared what it can derive. The name of its
  // generation is another, and the base it advances is the one sent last.
  writeGraphFile(t, filepath.Join(root, "package.json"), "{ }")
  compact, _, _, err := snapshotGraphShardStateAs(session, true)
  if err != nil || compact == nil {
    t.Fatalf("a compact transaction: %v", err)
  }
  if compact.Manifest != nil || compact.Universe != nil || len(compact.Upserts) != 0 {
    t.Fatal("a compact transaction carries its base's manifest, universe or shards")
  }
  if compact.BaseGeneration != reloaded.Generation || compact.Generation == reloaded.Generation {
    t.Fatalf("the compact generation %s advances %s, want %s", compact.Generation, compact.BaseGeneration, reloaded.Generation)
  }
}

func manifestDigests(snapshot *serveGraphSnapshot) map[string]string {
  digests := make(map[string]string, len(snapshot.Manifest))
  for _, reference := range snapshot.Manifest {
    digests[reference.Key] = reference.Digest
  }
  return digests
}

func upsertedShardKeys(snapshot *serveGraphSnapshot) []string {
  keys := make([]string, 0, len(snapshot.Upserts))
  for _, upsert := range snapshot.Upserts {
    keys = append(keys, upsert.Shard.Key)
  }
  return keys
}

func containsString(values []string, expected string) bool {
  for _, value := range values {
    if value == expected {
      return true
    }
  }
  return false
}
