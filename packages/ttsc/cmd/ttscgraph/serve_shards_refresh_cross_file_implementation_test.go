package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeShardsRefreshCrossFileImplementation verifies that an assignment
// carries install.ts edge evidence and its removal incrementally takes the
// call out of the Service shard. Full-lane equality shares the same compiler;
// assignment-shard payloads are not independently asserted here.
//
// 1. Publish Service.run and a separate install.ts assignment whose implementation calls helper.
// 2. Remove the cross-file assignment without changing service.ts.
// 3. Require initial evidence to name src/install.ts, an incremental declaration shard without the call and equality with the full projection.
//
// @evidence contracts/testing.md#behavioral-verification Require initial evidence to name src/install.ts, an incremental replacement of the declaration shard that no longer holds the call and equality with the full projection.
// @evidence contracts/testing.md#independent-expectations The expectations are literal over Service.run and an install.ts assignment calling helper: the initial edge from Service.run to helper must carry evidence file src/install.ts, and removing the assignment (service.ts untouched) must give mode incremental, changed, with a different digest and no such edge in the Service shard and committed shards equal to a full projection. The full-projection comparison runs another lane over the same compiler and extraction helpers, so it cannot independently detect a shared checker or extraction defect.
// @evidence contracts/testing.md#distinguishing-cases Publish Service.run and a separate install.ts assignment whose implementation calls helper. Remove the cross-file assignment without changing service.ts. Require initial evidence to name src/install.ts, an incremental declaration shard without the call and equality with the full projection.
// @evidence contracts/testing.md#execution-ownership TestServeShardsRefreshCrossFileImplementation is a Go source-unit entry. snapshotGraphShardState calls the actual prepareShardSnapshot transaction and completes each prepared projection, including fallback, with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeShardsRefreshCrossFileImplementation(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "include": ["src"]
}`)
  service := filepath.Join(root, "src", "service.ts")
  install := filepath.Join(root, "src", "install.ts")
  writeGraphFile(t, service, "export class Service { run(): void {} }\n")
  writeGraphFile(t, install, "import { Service } from './service';\nexport function helper(): void {}\nexport function install(value: Service): void { value.run = (): void => { helper(); }; }\n")

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if snapshot, _, _, err := snapshotGraphShardState(session); err != nil || snapshot == nil {
    t.Fatalf("initial shard snapshot = snapshot:%v error:%v", snapshot != nil, err)
  }
  serviceSource := session.compiler.Program().SourceFile(service)
  if serviceSource == nil {
    t.Fatal("service source was absent from resident program")
  }
  serviceKey := session.graphStore.sourceKeys[string(serviceSource.FileName())]
  initialService, exists := session.graphStore.shards[serviceKey]
  if serviceKey == "" || !exists || initialService.digest == "" {
    t.Fatal("initial Service shard has no committed identity or digest")
  }
  before := initialService.digest
  implementationCall := func(shard serveGraphShard) *graph.DumpEdge {
    for index, edge := range shard.Edges {
      if strings.Contains(edge.From, "#Service.run:method") && strings.Contains(edge.To, "#helper:function") {
        return &shard.Edges[index]
      }
    }
    return nil
  }
  if call := implementationCall(initialService.shard); call == nil || call.Evidence == nil || call.Evidence.File != "src/install.ts" {
    t.Fatalf("cross-file implementation edge = %#v", call)
  }

  if err := os.WriteFile(install, []byte("import { Service } from './service';\nexport function helper(): void {}\nexport function install(value: Service): void { void value; }\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  snapshot, mode, changed, err := snapshotGraphShardState(session)
  if err != nil {
    t.Fatal(err)
  }
  if snapshot == nil || mode != serveModeIncremental || !changed {
    t.Fatalf("cross-file implementation edit = snapshot:%v mode:%q changed:%v", snapshot != nil, mode, changed)
  }
  if session.graphStore.shards[serviceKey].digest == before {
    t.Fatal("declaration shard retained its cross-file implementation evidence")
  }
  currentServiceKey := session.graphStore.sourceKeys[string(serviceSource.FileName())]
  currentService, exists := session.graphStore.shards[currentServiceKey]
  if currentServiceKey == "" || !exists || currentService.digest == "" || currentService.digest == before {
    t.Fatalf("current Service shard was not replaced with a changed digest: key=%q shard=%#v", currentServiceKey, currentService)
  }
  if call := implementationCall(currentService.shard); call != nil {
    t.Fatalf("the removed implementation still calls helper: %#v", call)
  }
  assertServeShardFactsMatchFullDump(t, session)
}
