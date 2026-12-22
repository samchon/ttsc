package main

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestServeShardsPublishCreatedSource verifies a source that appears while the
// session is resident enters the generation as its own shard, and the authored
// consumer's shard is replaced under the key it had.
//
// This is the source-creation counterpart to deletion: freshness must publish
// the new source and refresh its consumer. This unit observes resident source
// membership and what the transaction carries, not resolution diagnostics,
// cross-file call edges, or downstream consumer queries.
//
//  1. Commit a project whose consumer imports a module that does not exist yet.
//  2. Create that module and request another shard snapshot.
//  3. Require a shard for the new source, a replaced shard for its dependent and
//     nothing else, with the universe the new root moved.
//
// @evidence contracts/testing.md#behavioral-verification Verifies the authored new source enters the resident program and acquires an upserted shard, and that the consumer's shard is the only other upsert. Actual call edges, diagnostic disappearance, and downstream consumer queries are not asserted.
// @evidence contracts/testing.md#independent-expectations The expectations are literal over a consumer that imports a not-yet-existing ./later: after src/later.ts is created, the snapshot must be changed with BaseGeneration equal to the initial generation and carry exactly those two shards, because the import newly resolved and no other file changed. The snapshot mode is not asserted.
// @evidence contracts/testing.md#distinguishing-cases Commit a project whose consumer imports a module that does not exist yet; Create that module and request another shard snapshot; Require a shard for the new source and a replaced shard for its dependent.
// @evidence contracts/testing.md#execution-ownership TestServeShardsPublishCreatedSource is a Go source-unit entry. snapshotGraphShardState calls the actual prepareShardSnapshot transaction and completes each prepared projection, including fallback, with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeShardsPublishCreatedSource(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "include": ["src"]
}`)
  consumerFile := filepath.Join(root, "src", "consumer.ts")
  writeGraphFile(t, consumerFile, "import { later } from './later';\nexport function consume(): number { return later(); }\n")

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
  consumerSource := session.compiler.Program().SourceFile(consumerFile)
  if consumerSource == nil {
    t.Fatal("fixture source was absent from resident program")
  }
  consumerKeyFile := consumerSource.FileName()
  initialConsumerKey := session.graphStore.sourceKeys[string(consumerKeyFile)]
  if initialConsumerKey == "" {
    t.Fatal("initial generation omitted the dependent source shard")
  }

  createdFile := filepath.Join(root, "src", "later.ts")
  writeGraphFile(t, createdFile, "export function later(): number { return 7; }\n")

  next, mode, changed, err := snapshotGraphShardState(session)
  if err != nil {
    t.Fatal(err)
  }
  if next == nil || !changed || next.BaseGeneration != initial.Generation {
    t.Fatalf("created-source generation = snapshot:%#v mode:%q changed:%v", next, mode, changed)
  }
  createdSource := session.compiler.Program().SourceFile(createdFile)
  if createdSource == nil {
    t.Fatal("created source did not enter the resident program")
  }
  createdKey := session.graphStore.sourceKeys[string(createdSource.FileName())]
  if createdKey == "" {
    t.Fatal("created source did not acquire a committed shard identity")
  }
  if !containsUpsertedShardKey(next, createdKey) {
    t.Fatalf("generation did not publish the created source shard %q", createdKey)
  }
  // The unchanged consumer text now calls something, so its shard is sent again
  // and the default libraries are not. The new root moves the universe.
  if keys := upsertedShardKeys(next); !slices.Equal(keys, []string{initialConsumerKey, createdKey}) || len(next.Deletes) != 0 {
    t.Fatalf("a created source sent %v and deleted %v", keys, next.Deletes)
  }
  if session.graphStore.sourceKeys[string(consumerKeyFile)] != initialConsumerKey || next.universeHeld {
    t.Fatal("a created source renamed its consumer's shard or kept the universe")
  }
  if next.compact(); next.Universe == nil {
    t.Fatal("a compact transaction hides a universe its receiver does not have")
  }
}

func containsUpsertedShardKey(snapshot *serveGraphSnapshot, expected string) bool {
  for _, upsert := range snapshot.Upserts {
    if upsert.Shard.Key == expected {
      return true
    }
  }
  return false
}
