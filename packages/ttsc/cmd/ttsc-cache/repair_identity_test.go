package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestRepairChangedContents verifies that an equal-length rewrite reaches repair.
//
//  1. Supply one damaged file, one good neighbor and their verified replacements.
//  2. Fail lookup with and without a competing preparation guard.
//  3. Repair from the stage and compare the returned files with the originals.
//  4. Check that a subsequent admission reads no more body contents.
//
// @evidence contracts/testing.md#behavioral-verification Lookup, preparation and repair operate on the same owned files and marker.
// @evidence contracts/testing.md#independent-expectations The literals give the two expected outputs. Only one file needs replacement.
// @evidence contracts/testing.md#distinguishing-cases A held guard prevents retirement. The bad body has the right size and its untouched neighbor has the right digest as well.
// @evidence contracts/testing.md#execution-ownership This test constructs its own stage and takes the local guard without a server or subprocess.
func TestRepairChangedContents(t *testing.T) {
  pack := packageartifacts.Pack{Name: "base", SHA256: strings.Repeat("a", 64), FileCount: 2}
  name := pack.Name + "-" + pack.SHA256
  final, stage := "base/packs/"+name, "base/staging/"+name+preparationStageSuffix
  contents := []string{"good", "kept"}
  actions := make([]packageartifacts.Action, len(contents))
  for i, content := range contents {
    actions[i] = packageartifacts.Action{
      Pack: pack.Name, ActionID: digestBytes([]byte("action-" + content)),
      OutputID: digestBytes([]byte(content)), BodyLength: int64(len(content)),
    }
  }
  store, err := openArtifactStore(t.TempDir(), &packageartifacts.Manifest{Packs: []packageartifacts.Pack{pack}, Actions: actions})
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  for _, owner := range []string{final, stage} {
    folder := filepath.Join(store.path, owner)
    if err := os.MkdirAll(filepath.Join(folder, "bodies"), 0700); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(filepath.Join(folder, ".complete"), []byte(pack.SHA256+"\n"), 0600); err != nil {
      t.Fatal(err)
    }
    for i, content := range contents {
      if i == 0 && owner == final {
        content = "oops"
      }
      if err := os.WriteFile(filepath.Join(folder, "bodies", actions[i].OutputID), []byte(content), 0600); err != nil {
        t.Fatal(err)
      }
    }
  }
  _, kept, found, err := store.get(actions[1].ActionID)
  if err != nil || !found {
    t.Fatalf("good neighbor: found=%v err=%v", found, err)
  }
  before, err := os.Stat(kept)
  if err != nil {
    t.Fatal(err)
  }
  reject := func() {
    t.Helper()
    if _, _, hit, err := store.get(actions[0].ActionID); err == nil || hit {
      t.Errorf("damaged body: hit=%v err=%v", hit, err)
    }
  }
  guard, err := holdPreparation(store, name)
  if err != nil {
    t.Fatal(err)
  }
  reject()
  if !admittedPack(store, pack, actions) {
    t.Error("lookup retired another preparation's marker")
  }
  if err := guard.Close(); err != nil {
    t.Fatal(err)
  }
  reject()
  if admittedPack(store, pack, actions) {
    t.Error("damaged bytes still admitted after failed lookup")
  }
  guard, err = holdPreparation(store, name)
  if err != nil {
    t.Fatal(err)
  }
  defer guard.Close()
  if err := repairPack(store, pack, actions, stage, final); err != nil {
    t.Fatal(err)
  }
  for i, action := range actions {
    _, file, hit, err := store.get(action.ActionID)
    if err != nil || !hit {
      t.Errorf("repaired body %d: hit=%v err=%v", i, hit, err)
      continue
    }
    if raw, err := os.ReadFile(file); err != nil || string(raw) != contents[i] {
      t.Errorf("repaired body %d: bytes=%q err=%v", i, raw, err)
    }
  }
  if after, err := os.Stat(kept); err != nil || !os.SameFile(before, after) {
    t.Errorf("intact neighbor replaced: %v", err)
  }
  store.verifyBody = nil
  if !admittedPack(store, pack, actions) {
    t.Error("repaired pack was refused")
  }
}
