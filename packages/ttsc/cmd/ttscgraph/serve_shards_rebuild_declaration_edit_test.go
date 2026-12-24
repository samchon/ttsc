package main

import (
  "os"
  "path/filepath"
  "testing"
)

// TestServeShardsRebuildDeclarationEdit verifies that a declaration-file
// edit reports rebuild from the initial generation, transmits the declaration
// and the unchanged consumer it breaks, and leaves committed facts equal to a
// full projection over the same compiler. Rebuild counts are not observed.
//
// 1. Publish a project whose number constant calls an ambient number-returning declaration.
// 2. Change the ambient declaration to return string.
// 3. Require a rebuild on the initial generation with both shards and the consumer's new assignment error.
//
// @evidence contracts/testing.md#behavioral-verification Require a changed rebuild response based on the initial generation that transmits the declaration's shard and the consumer's shard with its new assignment error, and committed-fact equality with the full projection. Other upserts and rebuild counts are not asserted.
// @evidence contracts/testing.md#independent-expectations The expectations are literal: a string assigned to a constant declared number is error 2322 in src/index.ts, which the first generation must not have. Changing the ambient api.d.ts return type must make the next shard snapshot mode rebuild, changed, with BaseGeneration equal to the initial generation. The full-projection comparison shares compiler and extraction helpers and cannot independently detect their shared defects.
// @evidence contracts/testing.md#distinguishing-cases The consumer's own text does not change, so a rebuild that checked it against the old declaration lacks the error, and one that replaced only the edited file does not transmit its shard.
// @evidence contracts/testing.md#execution-ownership TestServeShardsRebuildDeclarationEdit is a Go source-unit entry. snapshotGraphShardState calls the actual prepareShardSnapshot transaction and completes each prepared projection, including fallback, with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeShardsRebuildDeclarationEdit(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "include": ["src"]
}`)
  declaration := filepath.Join(root, "src", "api.d.ts")
  writeGraphFile(t, declaration, "export declare function external(): number;\n")
  consumer := filepath.Join(root, "src", "index.ts")
  writeGraphFile(t, consumer, "import { external } from './api';\nexport const value: number = external();\n")

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  initial, _, _, err := snapshotGraphShardState(session)
  if err != nil || initial == nil {
    t.Fatalf("initial shard snapshot = snapshot:%v error:%v", initial != nil, err)
  }
  mismatched := func(snapshot *serveGraphSnapshot, key string) bool {
    for _, upsert := range snapshot.Upserts {
      for _, diagnostic := range upsert.Shard.Diagnostics {
        if upsert.Shard.Key == key && diagnostic.File == "src/index.ts" && diagnostic.Code == 2322 && diagnostic.Category == "error" {
          return true
        }
      }
    }
    return false
  }
  keys := map[string]string{}
  for _, file := range []string{declaration, consumer} {
    source := session.compiler.Program().SourceFile(file)
    if source == nil {
      t.Fatalf("%s was absent from the resident program", file)
    }
    keys[file] = session.graphStore.sourceKeys[string(source.FileName())]
    if keys[file] == "" || !containsUpsertedShardKey(initial, keys[file]) {
      t.Fatalf("initial snapshot has no shard of %s", file)
    }
  }
  if mismatched(initial, keys[consumer]) {
    t.Fatal("the number-returning declaration already has the assignment error")
  }
  if err := os.WriteFile(declaration, []byte("export declare function external(): string;\n"), 0o644); err != nil {
    t.Fatal(err)
  }

  replacement, mode, changed, err := snapshotGraphShardState(session)
  if err != nil {
    t.Fatal(err)
  }
  if replacement == nil || mode != serveModeRebuild || !changed || replacement.BaseGeneration != initial.Generation {
    t.Fatalf("declaration edit = snapshot:%#v mode:%q changed:%v", replacement, mode, changed)
  }
  if !containsUpsertedShardKey(replacement, keys[declaration]) || !mismatched(replacement, keys[consumer]) {
    t.Fatalf("declaration edit sent %v, want %v with the consumer's assignment error", upsertedShardKeys(replacement), keys)
  }
  assertServeShardFactsMatchFullDump(t, session)
}
