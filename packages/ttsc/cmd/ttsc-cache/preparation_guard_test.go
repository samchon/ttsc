package main

import (
  "archive/zip"
  "bytes"
  "context"
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "fmt"
  "net/http"
  "net/http/httptest"
  "os"
  "path/filepath"
  "strings"
  "sync"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestPreparationGuardEndsWithItsHolder verifies that an ended preparation
// neither delays the next one nor leaves its partial download behind, while a
// running one keeps its guard and its files (samchon/ttsc#2247).
//
//  1. Take a pack's guard beside a partial download, and require that nobody else
//     gets the guard meanwhile.
//  2. Close only its handle, as the system does for a killed process, and prepare
//     the pack under a deadline far below the wait for a held guard.
//  3. Require the admitted pack, the removal of every download without a holder
//     and of the day-old stray, and the survival of the held one and the recent
//     stray.
//
// @evidence contracts/testing.md#behavioral-verification Takes the production guard, runs the production preparation over the same root, and reads the admitted pack and both staging directories.
// @evidence contracts/testing.md#independent-expectations The operating system frees a file lock with its handle, so nothing but the closed handle releases the guard; the directory listing names exactly the entries that still have a holder or are recent.
// @evidence contracts/testing.md#distinguishing-cases The prepared pack's own leftover, another pack's leftover, another pack's download with a live holder, and strays on both sides of a day take different branches; TestPreparePacks covers two running preparations of one pack.
// @evidence contracts/testing.md#execution-ownership The test owns one temporary root and one loopback server, and starts no process.
func TestPreparationGuardEndsWithItsHolder(t *testing.T) {
  body := []byte("package archive bytes")
  bodyHash := sha256.Sum256(body)
  outputID := hex.EncodeToString(bodyHash[:])
  var archive bytes.Buffer
  writer := zip.NewWriter(&archive)
  entry, err := writer.Create("bodies/" + outputID)
  if err != nil {
    t.Fatal(err)
  }
  if _, err := entry.Write(body); err != nil {
    t.Fatal(err)
  }
  if err := writer.Close(); err != nil {
    t.Fatal(err)
  }
  server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
    _, _ = w.Write(archive.Bytes())
  }))
  defer server.Close()
  archiveHash := sha256.Sum256(archive.Bytes())
  manifest := packageartifacts.Manifest{
    Packs: []packageartifacts.Pack{{
      Name: "base", URL: server.URL, SHA256: hex.EncodeToString(archiveHash[:]),
      Length: int64(archive.Len()), DecodedBytes: int64(len(body)), FileCount: 1,
    }},
    Actions: []packageartifacts.Action{{
      ActionID: strings.Repeat("a", 64), OutputID: outputID, BodySHA256: outputID,
      BodyLength: int64(len(body)), Pack: "base", Kind: "archive",
    }},
  }
  name := "base-" + manifest.Packs[0].SHA256

  store, err := openArtifactStore(t.TempDir(), &manifest)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  leave := func(entry string, age time.Duration) {
    t.Helper()
    if err := store.root.MkdirAll(entry, 0700); err != nil {
      t.Fatal(err)
    }
    if err := store.root.WriteFile(entry+"/pack.zip", []byte("partial"), 0600); err != nil {
      t.Fatal(err)
    }
    written := time.Now().Add(-age)
    if err := store.root.Chtimes(entry, written, written); err != nil {
      t.Fatal(err)
    }
  }
  leave("base/staging/"+name+".stage", 0)
  leave("base/staging/other.stage", 0)
  leave("base/staging/running.stage", 48*time.Hour)
  leave("base/staging/stray", 25*time.Hour)
  leave("overlay/staging/stray", 25*time.Hour)
  leave("overlay/staging/recent", 23*time.Hour)
  running, err := holdPreparation(store, "running")
  if err != nil {
    t.Fatal(err)
  }
  defer running.Close()

  holder, err := holdPreparation(store, name)
  if err != nil {
    t.Fatal(err)
  }
  if guard, err := holdPreparation(store, name); !errors.Is(err, errPreparationHeld) {
    if guard != nil {
      guard.Close()
    }
    t.Fatalf("a second preparation took a held guard: %v", err)
  }
  // A link in the guard's place would lock another file.
  if err := store.root.WriteFile("receipts/target", nil, 0600); err != nil {
    t.Fatal(err)
  }
  linked := filepath.Join(store.path, "base", "staging", "linked.guard")
  if err := os.Symlink(filepath.Join("..", "..", "receipts", "target"), linked); err == nil {
    if guard, err := holdPreparation(store, "linked"); err == nil || errors.Is(err, errPreparationHeld) {
      if guard != nil {
        guard.Close()
      }
      t.Fatalf("a linked guard was answered with %v", err)
    }
    if err := os.Remove(linked); err != nil {
      t.Fatal(err)
    }
  }

  // The system closes the handles of a process that ends, however it ends.
  if err := holder.Close(); err != nil {
    t.Fatal(err)
  }

  ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
  defer cancel()
  receipt, err := preparePacks(ctx, store, manifest, []string{"base"})
  if err != nil || receipt.DownloadedPacks != 1 {
    t.Fatalf("preparation after a killed holder: %+v %v", receipt, err)
  }
  for directory, expected := range map[string]string{
    "base/staging":    name + ".guard other.guard running.guard running.stage",
    "overlay/staging": "recent",
  } {
    entries, err := os.ReadDir(filepath.Join(store.path, filepath.FromSlash(directory)))
    if err != nil {
      t.Fatal(err)
    }
    var names []string
    for _, entry := range entries {
      names = append(names, entry.Name())
    }
    if strings.Join(names, " ") != expected {
      t.Errorf("%s holds %v, expected %s", directory, names, expected)
    }
  }
}

// TestPreparationGuardIsCreatedByManyAtOnce verifies that preparations which
// create one guard at the same moment agree on a single holder, and that every
// other one learns that it is held instead of failing.
//
//  1. Let several preparations ask for one new guard together, for many names.
//  2. Require one holder per name while it keeps the guard, and the held answer for
//     the others.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production guard from concurrent goroutines over one real store and classifies every answer.
// @evidence contracts/testing.md#independent-expectations An exclusive guard has exactly one holder, whichever goroutine wins.
// @evidence contracts/testing.md#distinguishing-cases Every name is new, so the creation itself is contended; TestPreparationGuardEndsWithItsHolder covers a guard that exists.
// @evidence contracts/testing.md#execution-ownership The test owns one temporary root, joins its goroutines and closes every guard; no elapsed time decides a result.
func TestPreparationGuardIsCreatedByManyAtOnce(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  const contenders = 8
  for round := range 200 {
    name := fmt.Sprintf("pack-%d", round)
    start := make(chan struct{})
    files := make([]*os.File, contenders)
    errs := make([]error, contenders)
    var group sync.WaitGroup
    for index := range contenders {
      group.Add(1)
      go func() {
        defer group.Done()
        <-start
        files[index], errs[index] = holdPreparation(store, name)
      }()
    }
    close(start)
    group.Wait()
    holders := 0
    for index, file := range files {
      if file != nil {
        holders++
        file.Close()
      } else if !errors.Is(errs[index], errPreparationHeld) {
        t.Errorf("%s: a contender failed: %v", name, errs[index])
      }
    }
    if holders != 1 {
      t.Fatalf("%s: %d preparations hold the guard", name, holders)
    }
  }
}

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
