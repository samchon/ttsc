package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestPrepareInterruptedRepair verifies that repair spends only reclaimed
// space and cannot leave a previously admitted marker behind (#3246, #3255).
//
//  1. Leave a gap followed by an equal-length or oversized damaged body.
//  2. Withhold the second replacement to interrupt repair and inspect the pack.
//  3. Supply the replacement and require admission with both original bodies.
//
// @evidence contracts/testing.md#behavioral-verification The production repair and admission paths see the on-disk state after a failed rename and after retry.
// @evidence contracts/testing.md#independent-expectations The second body consumes the entire two-body budget when oversized. The equal-length corruption cannot be detected by admission's size checks.
// @evidence contracts/testing.md#distinguishing-cases Moving the first body too early spends unavailable space. Leaving the old marker allows the next preparation to skip repair.
// @evidence contracts/testing.md#execution-ownership Each case owns its stage and store. No server or compiler runs.
func TestPrepareInterruptedRepair(t *testing.T) {
  pack := packageartifacts.Pack{Name: "base", SHA256: strings.Repeat("a", 64), FileCount: 2, DecodedBytes: 8}
  name := pack.Name + "-" + pack.SHA256
  final, stage := "base/packs/"+name, "base/staging/"+name+preparationStageSuffix
  contents := []string{"left", "good"}
  var actions []packageartifacts.Action
  for _, content := range contents {
    actions = append(actions, packageartifacts.Action{
      Pack: pack.Name, ActionID: digestBytes([]byte("action-" + content)),
      OutputID: digestBytes([]byte(content)), BodyLength: int64(len(content)),
    })
  }
  for _, damage := range []string{"oops", "oversize"} {
    t.Run(damage, func(t *testing.T) {
      store, err := openArtifactStore(t.TempDir(), &packageartifacts.Manifest{Packs: []packageartifacts.Pack{pack}, Actions: actions})
      if err != nil {
        t.Fatal(err)
      }
      defer store.close()
      write := func(relative, value string) {
        t.Helper()
        path := filepath.Join(store.path, relative)
        if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
          t.Fatal(err)
        }
        if err := os.WriteFile(path, []byte(value), 0600); err != nil {
          t.Fatal(err)
        }
      }
      first, second := "/bodies/"+actions[0].OutputID, "/bodies/"+actions[1].OutputID
      write(final+"/.complete", pack.SHA256+"\n")
      write(final+second, damage)
      write(stage+"/.complete", pack.SHA256+"\n")
      write(stage+first, contents[0])
      if err := repairPack(store, pack, actions, stage, final); err == nil {
        t.Fatal("missing replacement did not interrupt repair")
      }
      if _, err := store.root.Lstat(final + "/.complete"); admittedPack(store, pack, actions) || !os.IsNotExist(err) {
        t.Error("interrupted repair kept the marker")
      }
      if int64(len(damage)) == pack.DecodedBytes {
        if _, err := store.root.Lstat(final + first); !os.IsNotExist(err) {
          t.Error("grew a body before reclaiming space")
        }
      }
      write(stage+first, contents[0])
      write(stage+second, contents[1])
      if err := repairPack(store, pack, actions, stage, final); err != nil {
        t.Fatal(err)
      }
      if !admittedPack(store, pack, actions) {
        t.Fatal("retry did not publish a complete pack")
      }
      for i, action := range actions {
        data, err := os.ReadFile(filepath.Join(store.path, final, "bodies", action.OutputID))
        if err != nil || string(data) != contents[i] {
          t.Errorf("body %d after repair = %q, %v", i, data, err)
        }
      }
    })
  }
}
