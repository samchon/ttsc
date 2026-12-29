package main

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestServeShardsMergePendingAndNewEdits verifies a second disk edit cannot
// replace the invalidation closure of an earlier uncommitted generation. Both
// changed sources must enter the retry transaction before it can advance the
// shard-store base.
//
// 1. Publish index.ts and OtherBefore in a committed shard generation.
// 2. Change the first file, force a relative-root projection error, repair the root and change the second file. Require the pending first change and new second change to commit together on the incremental lane, clear pending state and match a full projection.
// 3. Change a return type, let the compiler take the edit, and refuse the read that records it. The next request would compare the edited shape with itself, so only a reload can still reach the unchanged consumer. Drop an import, save the dropped file too, and refuse the reload this needs. Restore the dropped file, so the next request sees the one edit the Program already holds, and require a reload again, after which the disk witness holds nothing of the dropped file.
// 4. Remove a file right after its edit was read. The answer states no digest for it, and the next request reloads.
//
// @evidence contracts/testing.md#behavioral-verification An accepted edit that could not be recorded reports the read error, keeps the committed store and makes the next request reload, whether the capture or the reload failed. Require the pending first change and new second change to commit together on the incremental lane, clear pending state and match a full projection.
// @evidence contracts/testing.md#independent-expectations The expectations are literal states over index.ts and other.ts: a first edit that fails projection with a relative root must leave pending set and the committed generation/sequence unchanged. Recovery after the second edit must be incremental and changed, clear pending, advance the original base once, and contain FirstAfter and OtherAfter without BeforeEdit or OtherBefore. Committed shards also equal a full projection over the same compiler and extraction helpers; that differential comparison cannot independently detect a shared checker or extraction defect.
// @evidence contracts/testing.md#distinguishing-cases Publish index.ts and OtherBefore in a committed shard generation. Change the first file, force a relative-root projection error, repair the root and change the second file. Require the pending first change and new second change to commit together on the incremental lane, clear pending state and match a full projection.
// @evidence contracts/testing.md#execution-ownership TestServeShardsMergePendingAndNewEdits is a Go source-unit entry. snapshotGraphShardState calls the actual prepareShardSnapshot transaction and completes each prepared projection, including fallback, with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeShardsMergePendingAndNewEdits(t *testing.T) {
  root := graphSessionFixture(t)
  other := filepath.Join(root, "src", "other.ts")
  writeGraphFile(t, other, "export class OtherBefore {}\n")
  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if snapshot, _, _, err := snapshotGraphShardState(session); err != nil || snapshot == nil {
    t.Fatalf("initial snapshot = snapshot:%v error:%v", snapshot != nil, err)
  }
  initialGeneration := session.graphStore.generation
  initialSequence := session.graphStore.sequence

  first := filepath.Join(root, "src", "index.ts")
  if err := os.WriteFile(first, []byte("export class FirstAfter {}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  session.cwd = "relative-project"
  if _, _, _, err := snapshotGraphShardState(session); err == nil {
    t.Fatal("first edit unexpectedly committed through invalid project root")
  }
  if session.pending == nil {
    t.Fatal("failed first edit left no pending invalidation")
  }
  if session.graphStore.generation != initialGeneration || session.graphStore.sequence != initialSequence {
    t.Fatal("failed first edit advanced the committed shard-store base")
  }

  session.cwd = root
  if err := os.WriteFile(other, []byte("export class OtherAfter {}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  recovered, mode, changed, err := snapshotGraphShardState(session)
  if err != nil {
    t.Fatal(err)
  }
  if recovered == nil || mode != serveModeIncremental || !changed || session.pending != nil {
    t.Fatalf("merged recovery = snapshot:%v mode:%q changed:%v pending:%v", recovered != nil, mode, changed, session.pending != nil)
  }
  if recovered.BaseGeneration != initialGeneration || recovered.Sequence != initialSequence+1 {
    t.Fatalf("recovery did not advance the original base once: %#v", recovered)
  }
  foundFirst, foundOther := false, false
  for _, committed := range session.graphStore.shards {
    for _, node := range committed.shard.Nodes {
      switch node.Name {
      case "FirstAfter":
        foundFirst = true
      case "OtherAfter":
        foundOther = true
      case "BeforeEdit", "OtherBefore":
        t.Errorf("recovered store retained old declaration %q", node.Name)
      }
    }
  }
  if !foundFirst || !foundOther {
    t.Errorf("recovered store missed literal edits: FirstAfter=%v OtherAfter=%v", foundFirst, foundOther)
  }
  assertServeShardFactsMatchFullDump(t, session)

  pick := func(name string) string {
    return "export class One { mark = 1; }\nexport class Two { mark = 2; }\nexport function pick(): " + name + " { return new " + name + "(); }\n"
  }
  writeGraphFile(t, other, pick("One"))
  writeGraphFile(t, first, "import { pick } from './other';\nexport const mark = pick().mark;\n")
  if snapshot, _, _, err := snapshotGraphShardState(session); err != nil || snapshot == nil {
    t.Fatalf("consumer snapshot = snapshot:%v error:%v", snapshot != nil, err)
  }
  // The disk refuses the edited file once the compiler holds it, so only the
  // capture of its state fails.
  refuse := func(label string, held func() bool) {
    t.Helper()
    committed := session.graphStore
    session.disk.metadata = func(path string) diskMetadata {
      if filepath.Base(path) == "other.ts" {
        return diskMetadata{}
      }
      metadata := readDiskMetadata(path)
      if filepath.Base(path) == "dropped.ts" {
        // Old stamps let the witness record the file just written.
        metadata.modified -= 1 << 40
        metadata.changed -= 1 << 40
      }
      return metadata
    }
    session.disk.read = func(path string) ([]byte, error) {
      if filepath.Base(path) == "other.ts" && held() {
        return nil, os.ErrPermission
      }
      return os.ReadFile(path)
    }
    if snapshot, _, changed, err := snapshotGraphShardState(session); !errors.Is(err, os.ErrPermission) || snapshot != nil || changed || session.graphStore != committed {
      t.Fatalf("%s: unreadable accepted edit = snapshot:%v changed:%v error:%v", label, snapshot != nil, changed, err)
    }
    session.disk.metadata, session.disk.read = readDiskMetadata, os.ReadFile
  }
  reloads := func(label string) {
    t.Helper()
    if snapshot, mode, _, err := snapshotGraphShardState(session); err != nil || snapshot == nil || mode != serveModeReload || session.pending != nil {
      t.Fatalf("%s: recovered accepted edit = snapshot:%v mode:%q pending:%v error:%v", label, snapshot != nil, mode, session.pending != nil, err)
    }
    assertServeShardFactsMatchFullDump(t, session)
    if snapshot, mode, _, err := snapshotGraphShardState(session); err != nil || snapshot != nil || mode != serveModeUnchanged {
      t.Fatalf("%s: after recovery = snapshot:%v mode:%q error:%v", label, snapshot != nil, mode, err)
    }
  }
  writeGraphFile(t, other, pick("Two"))
  refuse("capture", func() bool {
    return strings.Contains(session.compiler.Program().SourceFile(other).Text(), "new Two")
  })
  reloads("capture")

  // Only other.ts leads to dropped.ts, so removing its import takes that file
  // out of the Program, and saving both reloads.
  dropped := filepath.Join(root, "lib", "dropped.ts")
  writeGraphFile(t, dropped, "export const dropped = 1;\n")
  writeGraphFile(t, other, "import '../lib/dropped';\n"+pick("Two"))
  if snapshot, _, _, err := snapshotGraphShardState(session); err != nil || snapshot == nil || session.compiler.Program().SourceFile(dropped) == nil {
    t.Fatalf("importing snapshot = snapshot:%v error:%v", snapshot != nil, err)
  }
  droppedFile := session.compiler.Program().SourceFile(dropped).FileName()
  witnessed := func() (bool, bool) {
    _, row := session.disk.rows[string(droppedFile)]
    _, text := session.disk.texts[string(droppedFile)]
    return row, text
  }
  writeGraphFile(t, dropped, "export const dropped = 2;\n")
  writeGraphFile(t, other, pick("One"))
  former := session.compiler
  refuse("reload", func() bool { return session.compiler != former })
  if row, text := witnessed(); !row || !text {
    t.Fatalf("the refused reload forgot the dropped file: row=%v text=%v", row, text)
  }
  writeGraphFile(t, dropped, "export const dropped = 1;\n")
  reloads("reload")
  // The witness follows the inputs, or a long session would keep every source
  // object its Programs ever dropped.
  if row, text := witnessed(); row || text {
    t.Errorf("the witness still holds the dropped file: row=%v text=%v", row, text)
  }

  // The file goes once its edit was read. The generation holds the edit, but no
  // digest of bytes a consumer could still read.
  writeGraphFile(t, other, pick("Two"))
  session.disk.read = func(path string) ([]byte, error) {
    content, err := os.ReadFile(path)
    if filepath.Base(path) == "other.ts" {
      _ = os.Remove(path)
    }
    return content, err
  }
  snapshot, mode, _, err := snapshotGraphShardState(session)
  session.disk.read = os.ReadFile
  if err != nil || snapshot == nil || mode != serveModeIncremental {
    t.Fatalf("an edit whose file is gone = snapshot:%v mode:%q error:%v", snapshot != nil, mode, err)
  }
  for path := range session.diskDigests {
    if filepath.Base(path) == "other.ts" {
      t.Errorf("a digest stands for the removed %s", path)
    }
  }
  reloads("vanished")
}
