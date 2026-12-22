package main

import (
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// TestServeShardsPruneUnreferencedExternalEndpoints verifies an external leaf
// stands, leaves and returns with the edges that name it, and that the shard of
// the external leaves is sent only when one moved.
//
//  1. Publish a local call to an ambient external declaration and record its endpoint identity.
//  2. Edit the caller around the call and require the caller's shard alone.
//  3. Remove the last owning call while retaining the ambient import. Require the
//     external shard too and the endpoint in no index.
//  4. Write the call again and require the endpoint back.
//
// @evidence contracts/testing.md#behavioral-verification The transactions' upserts and every index of the store are read after real edits, and the committed shards are compared with a full projection.
// @evidence contracts/testing.md#independent-expectations The expectations are literal: one caller names one endpoint, so its count is one or it is in no index, and only the edits that add or remove the call move the endpoint's shard. The full-projection comparison runs another lane over the same compiler and extraction helpers, so it cannot independently detect a shared checker or extraction defect.
// @evidence contracts/testing.md#distinguishing-cases An edit that keeps the only reference is contrasted with one that removes it and one that writes it again.
// @evidence contracts/testing.md#execution-ownership TestServeShardsPruneUnreferencedExternalEndpoints is a Go source-unit entry. snapshotGraphShardState calls the actual prepareShardSnapshot transaction and completes each prepared projection, including fallback, with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeShardsPruneUnreferencedExternalEndpoints(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "include": ["src"]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "api.d.ts"), "export declare function external(): number;\n")
  index := filepath.Join(root, "src", "index.ts")
  writeGraphFile(t, index, "import { external } from './api';\nexport function run(): number { return external(); }\n")

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if snapshot, _, _, err := snapshotGraphShardState(session); err != nil || snapshot == nil {
    t.Fatalf("initial shard snapshot = snapshot:%v error:%v", snapshot != nil, err)
  }
  source := session.compiler.Program().SourceFile(index)
  if source == nil {
    t.Fatal("fixture source was absent from resident program")
  }
  sourceKey := session.graphStore.sourceKeys[string(source.FileName())]
  if len(session.graphStore.externalNodes) != 1 {
    t.Fatalf("fixture source must reach one external endpoint: %v", session.graphStore.externalNodes)
  }
  var externalID string
  for id, endpoint := range session.graphStore.externalNodes {
    externalID = id
    if !endpoint.External || endpoint.Name != "external" || session.graphStore.references[id] != 1 || session.graphStore.nodeOwners[id] != externalServeGraphShardKey {
      t.Fatalf("fixture endpoint is not the singly referenced external callable: id=%q node=%#v references=%d", id, endpoint, session.graphStore.references[id])
    }
  }

  // An edit that keeps the endpoint leaves its shard out of the transaction.
  if err := os.WriteFile(index, []byte("import { external } from './api';\nexport function run(): number { return external() + 1; }\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  kept, _, _, err := snapshotGraphShardState(session)
  if err != nil || kept == nil || !slices.Equal(upsertedShardKeys(kept), []string{sourceKey}) || session.graphStore.references[externalID] != 1 {
    t.Fatalf("an edit beside a standing endpoint: snapshot=%+v error=%v", kept, err)
  }

  if err := os.WriteFile(index, []byte("import { external } from './api';\nexport function run(): number { return 1; }\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  snapshot, mode, changed, err := snapshotGraphShardState(session)
  if err != nil {
    t.Fatal(err)
  }
  if snapshot == nil || mode != serveModeIncremental || !changed {
    t.Fatalf("external endpoint edit = snapshot:%v mode:%q changed:%v", snapshot != nil, mode, changed)
  }
  if keys := upsertedShardKeys(snapshot); !slices.Equal(keys, []string{externalServeGraphShardKey, sourceKey}) {
    t.Fatalf("a dropped endpoint sent %v", keys)
  }
  _, counted := session.graphStore.references[externalID]
  _, owned := session.graphStore.nodeOwners[externalID]
  if counted || owned || len(session.graphStore.externalWireIDs) != 0 {
    t.Fatalf("external endpoint %s remained in an index: counted=%v owned=%v wires=%v", externalID, counted, owned, session.graphStore.externalWireIDs)
  }
  if _, exists := session.graphStore.externalNodes[externalID]; exists {
    t.Fatalf("external endpoint %s remained in the wire endpoint cache", externalID)
  }
  for id, node := range session.graphStore.nodes {
    if node.External {
      t.Fatalf("external endpoint %s remained in the internal endpoint cache as %s", externalID, id)
    }
  }
  assertServeShardFactsMatchFullDump(t, session)

  // The endpoint returns with its first new reference.
  if err := os.WriteFile(index, []byte("import { external } from './api';\nexport function run(): number { return external(); }\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  returned, _, _, err := snapshotGraphShardState(session)
  if err != nil || returned == nil || !slices.Equal(upsertedShardKeys(returned), []string{externalServeGraphShardKey, sourceKey}) || session.graphStore.references[externalID] != 1 {
    t.Fatalf("a returned endpoint: snapshot=%+v error=%v", returned, err)
  }
  assertServeShardFactsMatchFullDump(t, session)
}
