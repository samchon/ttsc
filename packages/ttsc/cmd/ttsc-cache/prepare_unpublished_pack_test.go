package main

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestUnpublishedPackSkipsBodies verifies that waiting for publication costs
// the same for a small and a large pack (#3454).
//
//  1. Fill a pack with distinct one-byte outputs and leave the marker absent.
//  2. Compare admission allocations for one and all outputs, then repeat with
//     a damaged marker.
//  3. Publish the pack, then change the length of the last body.
//
// @evidence contracts/testing.md#behavioral-verification The preparation loop's admission check reads an actual pack in a temporary store.
// @evidence contracts/testing.md#independent-expectations A missing or damaged receipt decides rejection before any length check. Each extra Lstat would allocate at least one file description.
// @evidence contracts/testing.md#distinguishing-cases All bodies exist, so a premature walk reaches the last one. A published pack requires every length to agree.
// @evidence contracts/testing.md#execution-ownership This serial Go unit measures allocations without a timer, a server or another process.
func TestUnpublishedPackSkipsBodies(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  pack := packageartifacts.Pack{Name: "base", SHA256: digestBytes([]byte("pack")), FileCount: 64}
  folder := filepath.Join(store.path, "base", "packs", pack.Name+"-"+pack.SHA256)
  if err := os.MkdirAll(filepath.Join(folder, "bodies"), 0700); err != nil {
    t.Fatal(err)
  }
  actions := make([]packageartifacts.Action, pack.FileCount)
  for i := range actions {
    data := []byte{byte(i)}
    output := digestBytes(data)
    actions[i] = packageartifacts.Action{Pack: pack.Name, OutputID: output, BodyLength: 1}
    if err := os.WriteFile(filepath.Join(folder, "bodies", output), data, 0600); err != nil {
      t.Fatal(err)
    }
  }
  work := func(size int) float64 {
    candidate := pack
    candidate.FileCount = size
    return testing.AllocsPerRun(10, func() {
      if admittedPack(store, candidate, actions[:size]) {
        t.Fatal("accepted an unpublished pack")
      }
    })
  }
  marker := filepath.Join(folder, ".complete")
  for _, state := range []string{"absent", "damaged"} {
    if state == "damaged" {
      if err := os.WriteFile(marker, []byte(digestBytes([]byte("other"))+"\n"), 0600); err != nil {
        t.Fatal(err)
      }
    }
    small, large := work(1), work(len(actions))
    if large-small >= float64(len(actions)-1) {
      t.Errorf("unpublished pack walked bodies with %s marker: %.0f vs %.0f allocations", state, small, large)
    }
  }
  if err := os.WriteFile(marker, []byte(pack.SHA256+"\n"), 0600); err != nil {
    t.Fatal(err)
  }
  if !admittedPack(store, pack, actions) {
    t.Fatal("rejected the published pack")
  }
  if err := os.WriteFile(filepath.Join(folder, "bodies", actions[len(actions)-1].OutputID), nil, 0600); err != nil {
    t.Fatal(err)
  }
  if admittedPack(store, pack, actions) {
    t.Fatal("accepted a truncated body")
  }
}
