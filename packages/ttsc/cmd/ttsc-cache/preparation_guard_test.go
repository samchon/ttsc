package main

import (
  "archive/zip"
  "bufio"
  "bytes"
  "context"
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "net/http"
  "net/http/httptest"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestPreparationGuardEndsWithItsHolder verifies that a killed preparation
// neither delays the next one nor leaves its partial download behind, while a
// running one keeps its guard and its files (samchon/ttsc#2247).
//
//  1. Let a child process take a pack's guard and leave a partial download, and
//     require that nobody else gets the guard while it runs.
//  2. Kill the child, and prepare the pack under a deadline far below the wait
//     for a held guard.
//  3. Require the admitted pack, the removal of every download without a holder
//     and of the day-old stray, and the survival of the held one and the recent
//     stray.
//
// @evidence contracts/testing.md#behavioral-verification Runs the production guard in a real child process that is killed, then the production preparation over the same root, and reads the admitted pack and both staging directories.
// @evidence contracts/testing.md#independent-expectations The operating system ends the child, so nothing in it releases the guard; the directory listing names exactly the entries that still have a holder or are recent.
// @evidence contracts/testing.md#distinguishing-cases The prepared pack's own leftover, another pack's leftover, another pack's download with a live holder, and strays on both sides of a day take different branches; TestPreparePacks covers two running preparations of one pack.
// @evidence contracts/testing.md#execution-ownership The test owns one temporary root, one loopback server and one child of its own test binary, which it kills and awaits.
func TestPreparationGuardEndsWithItsHolder(t *testing.T) {
  if root := os.Getenv("TTSC_TEST_GUARD_ROOT"); root != "" {
    store, err := openArtifactStore(root, nil)
    if err != nil {
      t.Fatal(err)
    }
    guard, err := holdPreparation(store, os.Getenv("TTSC_TEST_GUARD_NAME"))
    if err != nil {
      t.Fatal(err)
    }
    os.Stdout.WriteString("held\n")
    time.Sleep(time.Minute)
    guard.Close()
    return
  }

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

  child := exec.Command(os.Args[0], "-test.run=^TestPreparationGuardEndsWithItsHolder$")
  child.Env = append(os.Environ(), "TTSC_TEST_GUARD_ROOT="+store.path, "TTSC_TEST_GUARD_NAME="+name)
  stdout, err := child.StdoutPipe()
  if err != nil {
    t.Fatal(err)
  }
  if err := child.Start(); err != nil {
    t.Fatal(err)
  }
  defer func() {
    child.Process.Kill()
    child.Wait()
  }()
  if line, err := bufio.NewReader(stdout).ReadString('\n'); err != nil || line != "held\n" {
    t.Fatalf("child did not take the guard: %q %v", line, err)
  }
  if guard, err := holdPreparation(store, name); !errors.Is(err, errPreparationHeld) {
    if guard != nil {
      guard.Close()
    }
    t.Fatalf("a second preparation took a held guard: %v", err)
  }
  if err := child.Process.Kill(); err != nil {
    t.Fatal(err)
  }
  child.Wait()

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
