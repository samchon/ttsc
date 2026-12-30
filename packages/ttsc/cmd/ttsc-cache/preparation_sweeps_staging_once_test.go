package main

import (
  "context"
  "net/http"
  "net/http/httptest"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestPreparationSweepsStagingOnce verifies that one preparation sweeps the
// staging directories once, however many packs it downloads, and that a
// preparation without a download never sweeps.
//
//  1. Leave one download without a holder, and prepare two packs. While each pack
//     is served, its server leaves another one.
//  2. Require that the first leftover is gone and that both later ones stay.
//  3. Prepare the admitted packs again, and require the same two.
//
// @evidence contracts/testing.md#behavioral-verification Runs the production preparation of two packs and reads which leftovers the staging directory still holds.
// @evidence contracts/testing.md#independent-expectations A sweep removes every download without a holder, so each leftover that stays proves that no sweep followed its creation.
// @evidence contracts/testing.md#distinguishing-cases The leftovers stand before the only sweep, before the second pack and after it; a call that downloads nothing adds the case without a sweep.
// @evidence contracts/testing.md#execution-ownership The test owns one temporary root and two loopback servers, and starts no process.
func TestPreparationSweepsStagingOnce(t *testing.T) {
  var store *artifactStore
  leave := func(name string) {
    if err := store.root.MkdirAll("base/staging/"+name+preparationStageSuffix, 0700); err != nil {
      t.Error(err)
    }
  }
  // Each server leaves its download before it passes the pack on.
  serve := func(fixture packFixture, leftover string) string {
    source := fixture.manifest.Packs[0].URL
    server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
      leave(leftover)
      http.Redirect(w, r, source, http.StatusFound)
    }))
    t.Cleanup(server.Close)
    return server.URL
  }
  first, second := newPackFixture(t, "first archive"), newPackFixture(t, "second archive")
  manifest := first.manifest
  manifest.Packs[0].URL = serve(first, "during-first")
  pack, action := second.manifest.Packs[0], second.manifest.Actions[0]
  pack.Name, pack.URL = "other", serve(second, "during-second")
  action.ActionID, action.Pack = strings.Repeat("b", 64), "other"
  manifest.Packs = append(manifest.Packs, pack)
  manifest.Actions = append(manifest.Actions, action)

  store, err := openArtifactStore(t.TempDir(), &manifest)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  leave("before")
  for _, downloads := range []int{2, 0} {
    receipt, err := preparePacks(context.Background(), store, manifest, []string{"base", "other"})
    if err != nil || receipt.DownloadedPacks != downloads {
      t.Fatalf("preparing two packs: %+v %v", receipt, err)
    }
    entries, err := os.ReadDir(filepath.Join(store.path, "base", "staging"))
    if err != nil {
      t.Fatal(err)
    }
    var left []string
    for _, entry := range entries {
      if strings.HasSuffix(entry.Name(), preparationStageSuffix) {
        left = append(left, entry.Name())
      }
    }
    if strings.Join(left, " ") != "during-first.stage during-second.stage" {
      t.Errorf("after %d downloads the staging directory holds %v", downloads, left)
    }
  }
}
