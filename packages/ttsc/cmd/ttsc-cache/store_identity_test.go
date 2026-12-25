package main

import (
  "crypto/sha256"
  "encoding/hex"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestArtifactStoreChangedPin verifies that verification belongs to the pinned file.
//
// Verifies: an equal-length change during one store lifetime cannot reuse an old digest.
// 1. Publish a body and read it twice while the pin is live.
// 2. Rewrite the file or replace it with another file of the same size and timestamp.
// 3. Require the store to refuse the new bytes without reopening the store.
//
// @evidence contracts/testing.md#behavioral-verification The actual store publishes the mapping, owns the pin and decides the later hit.
// @evidence contracts/testing.md#independent-expectations Only the original literal hashes to the declared output. Both alternatives have the same length.
// @evidence contracts/testing.md#distinguishing-cases A changed time on the same file and a changed file with the same time exercise separate checks. The intact reads must share one pin.
// @evidence contracts/testing.md#execution-ownership The unit uses only temporary files and direct calls. A replacement is attempted where the filesystem allows renaming an open file.
func TestArtifactStoreChangedPin(t *testing.T) {
  for _, mode := range []string{"rewrite", "replace"} {
    t.Run(mode, func(t *testing.T) {
      store, err := openArtifactStore(t.TempDir(), nil)
      if err != nil {
        t.Fatal(err)
      }
      defer store.close()
      action := strings.Repeat("a", 64)
      sum := sha256.Sum256([]byte("body"))
      name, err := store.put(action, hex.EncodeToString(sum[:]), 4, strings.NewReader("body"))
      if err != nil {
        t.Fatal(err)
      }
      for range 2 {
        if _, location, hit, err := store.get(action); err != nil || !hit || location != name {
          t.Fatalf("intact body: %q %v %v", location, hit, err)
        }
      }
      if usage, err := accountArtifactStore(store); err != nil || usage.PinnedBytes != 4 {
        t.Fatalf("pinned bytes: %d %v", usage.PinnedBytes, err)
      }
      before, err := os.Stat(name)
      if err != nil {
        t.Fatal(err)
      }
      stamp := before.ModTime()
      if mode == "replace" {
        if err := os.Rename(name, name+".old"); err != nil {
          t.Skipf("cannot rename a pinned body: %v", err)
        }
      } else {
        stamp = stamp.Add(-time.Hour)
      }
      if err := os.WriteFile(name, []byte("edit"), 0600); err != nil {
        t.Fatal(err)
      }
      if err := os.Chtimes(name, stamp, stamp); err != nil {
        t.Fatal(err)
      }
      if _, _, hit, err := store.get(action); err == nil || hit {
        t.Fatalf("changed pinned body returned: hit=%v err=%v", hit, err)
      }
    })
  }
}

// TestPutVerification verifies the lifetime of the digest of an incoming body.
//
//  1. Count file checks for a new body, a preexisting one and a damaged one.
//  2. Look up the published action again or require a miss after refusal.
//  3. Reopen each successful store and require one fresh check for two hits.
//
// @evidence contracts/testing.md#behavioral-verification The counter delegates to the production verifier on each actual file read.
// @evidence contracts/testing.md#independent-expectations The incoming bytes prove only the file linked by this put. Other files must establish their own digest.
// @evidence contracts/testing.md#distinguishing-cases Identical and corrupt existing files have equal length. Reopening discards the earlier proof.
// @evidence contracts/testing.md#execution-ownership All puts, reads and counters are local to a temporary store in the Go unit.
func TestPutVerification(t *testing.T) {
  for _, mode := range []string{"fresh", "existing", "damaged"} {
    t.Run(mode, func(t *testing.T) {
      root := t.TempDir()
      checks := 0
      open := func() *artifactStore {
        store, err := openArtifactStore(root, nil)
        if err != nil {
          t.Fatal(err)
        }
        store.verifyBody = func(body io.Reader, value mapping) error {
          checks++
          return verifyBody(body, value)
        }
        t.Cleanup(func() { store.close() })
        return store
      }
      store := open()
      action := strings.Repeat("a", 64)
      sum := sha256.Sum256([]byte("body"))
      output := hex.EncodeToString(sum[:])
      want := 0
      if mode != "fresh" {
        want++
        text := "body"
        if mode == "damaged" {
          text = "edit"
        }
        if err := os.WriteFile(filepath.Join(root, "overlay", "bodies", output), []byte(text), 0600); err != nil {
          t.Fatal(err)
        }
      }
      _, err := store.put(action, output, 4, strings.NewReader("body"))
      if (err != nil) != (mode == "damaged") {
        t.Fatalf("put: %v", err)
      }
      if _, _, hit, err := store.get(action); err != nil || hit != (mode != "damaged") {
        t.Fatalf("lookup: hit=%v err=%v", hit, err)
      }
      if checks != want {
        t.Errorf("body checks after put and lookup = %d, want %d", checks, want)
      }
      if mode == "damaged" {
        return
      }
      checks = 0
      reader := open()
      for range 2 {
        if _, _, hit, err := reader.get(action); err != nil || !hit {
          t.Fatalf("independent reader: hit=%v err=%v", hit, err)
        }
      }
      if checks != 1 {
        t.Errorf("independent body checks = %d, want 1", checks)
      }
    })
  }
}

// TestOverlayMappings verifies that a publisher and a lookup accept the same records.
//
//  1. Publish an empty body with an explicit zero length.
//  2. Remove the size, replace it with null or exceed the body budget.
//  3. Put a link in place of a valid mapping and compare both readers.
//
// @evidence contracts/testing.md#behavioral-verification Both readers see the same stored output through their normal entry points.
// @evidence contracts/testing.md#independent-expectations The empty body digest comes from the literal empty input. Only an explicit zero names its length.
// @evidence contracts/testing.md#distinguishing-cases A valid empty record, absent and invalid sizes, an alias and a missing record have distinct outcomes.
// @evidence contracts/testing.md#execution-ownership The test owns all mappings and bodies in one temporary directory and calls no process.
func TestOverlayMappings(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  action := strings.Repeat("b", 64)
  sum := sha256.Sum256(nil)
  output := hex.EncodeToString(sum[:])
  if _, err := store.put(action, output, 0, strings.NewReader("")); err != nil {
    t.Fatal(err)
  }
  index := filepath.Join(store.path, "overlay", "actions", action)
  check := func(label string, valid bool) {
    t.Helper()
    value, _, hit, lookupErr := store.get(action)
    records, recordErr := readRecordedMappings(store)
    if valid {
      if lookupErr != nil || !hit || value.OutputID != output || value.Size != 0 || recordErr != nil || records[action] != value {
        t.Errorf("%s: lookup=%+v hit=%v err=%v records=%v err=%v", label, value, hit, lookupErr, records, recordErr)
      }
    } else if hit || lookupErr == nil || recordErr == nil {
      t.Errorf("%s: hit=%v lookup=%v publisher=%v", label, hit, lookupErr, recordErr)
    }
  }
  check("zero", true)
  copy := filepath.Join(store.path, "receipts", "original")
  if err := os.Rename(index, copy); err != nil {
    t.Fatal(err)
  }
  if _, _, hit, err := store.get(action); hit || err != nil {
    t.Fatalf("missing mapping: hit=%v err=%v", hit, err)
  }
  for _, suffix := range []string{"", `,"size":null`, `,"size":-1`, `,"size":536870913`} {
    if err := os.WriteFile(index, []byte(`{"outputID":"`+output+`"`+suffix+`}`), 0600); err != nil {
      t.Fatal(err)
    }
    check("invalid length "+suffix, false)
  }
  if err := os.Remove(index); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(filepath.Join("..", "..", "receipts", "original"), index); err == nil {
    check("linked action", false)
  }
}

// TestArtifactStoreMarker verifies that both readers require the actual admission marker.
//
// Verifies: the marker must be an ordinary file containing the digest and one newline.
// 1. Lay out one admitted body and check both preparation and lookup.
// 2. Remove the marker and then supply an oversized one.
// 3. Replace the marker with a link to an otherwise valid receipt where supported.
// 4. Link the bodies directory to the original files inside the same pack.
//
// @evidence contracts/testing.md#behavioral-verification Both admission and lookup read the temporary pack directly.
// @evidence contracts/testing.md#independent-expectations The marker bytes follow the publisher format. A missing marker means a miss and a damaged marker means an error.
// @evidence contracts/testing.md#distinguishing-cases A valid marker, an absent file, trailing data and an alias separate identity from content.
// @evidence contracts/testing.md#execution-ownership The test builds the directory directly without a server, compiler or helper.
func TestArtifactStoreMarker(t *testing.T) {
  pack := packageartifacts.Pack{Name: "base", SHA256: strings.Repeat("a", 64), FileCount: 1}
  sum := sha256.Sum256([]byte("body"))
  action := packageartifacts.Action{Pack: pack.Name, ActionID: strings.Repeat("c", 64), OutputID: hex.EncodeToString(sum[:]), BodyLength: 4}
  manifest := packageartifacts.Manifest{Packs: []packageartifacts.Pack{pack}, Actions: []packageartifacts.Action{action}}
  store, err := openArtifactStore(t.TempDir(), &manifest)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  folder := filepath.Join(store.path, "base", "packs", pack.Name+"-"+pack.SHA256)
  if err := os.MkdirAll(filepath.Join(folder, "bodies"), 0700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(folder, "bodies", action.OutputID), []byte("body"), 0600); err != nil {
    t.Fatal(err)
  }
  marker := filepath.Join(folder, ".complete")
  check := func(reason string, valid, invalid bool) {
    t.Helper()
    admitted := admittedPack(store, pack, manifest.Actions)
    _, _, hit, err := store.get(action.ActionID)
    if admitted != valid || hit != valid || (err != nil) != invalid {
      t.Errorf("%s: admitted=%v hit=%v err=%v", reason, admitted, hit, err)
    }
  }
  data := []byte(pack.SHA256 + "\n")
  if err := os.WriteFile(marker, data, 0600); err != nil {
    t.Fatal(err)
  }
  check("ordinary", true, false)
  if err := os.Rename(marker, marker+".copy"); err != nil {
    t.Fatal(err)
  }
  check("missing", false, false)
  if err := os.WriteFile(marker, append(data, 'x'), 0600); err != nil {
    t.Fatal(err)
  }
  check("trailing byte", false, true)
  if err := os.Remove(marker); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(".complete.copy", marker); err == nil {
    check("link", false, true)
    if err := os.Remove(marker); err != nil {
      t.Fatal(err)
    }
  }
  if err := os.Rename(marker+".copy", marker); err != nil {
    t.Fatal(err)
  }
  dir := filepath.Join(folder, "bodies")
  if err := os.Rename(dir, dir+".copy"); err != nil {
    t.Skipf("cannot move the pinned directory: %v", err)
  }
  check("absent directory", false, false)
  if err := os.Symlink("bodies.copy", dir); err == nil {
    check("linked directory", false, true)
  }
}

// TestUnpublishedPins verifies that a rejected index creates no reader obligation.
//
//  1. Publish one four-byte output.
//  2. Block a second index with a nonempty directory and try two new outputs.
//  3. Fail with the original output too, then read the first answer again.
//
// @evidence contracts/testing.md#behavioral-verification The real rename fails after the store has validated the output. Accounting reports all open pins.
// @evidence contracts/testing.md#independent-expectations Only the four bytes of the first publication were ever returned.
// @evidence contracts/testing.md#distinguishing-cases A new pin has to be released while a previously served one must survive the same failure.
// @evidence contracts/testing.md#execution-ownership A temporary directory owns the index and bodies. There is no subprocess.
func TestUnpublishedPins(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  good, blocked := strings.Repeat("a", 64), strings.Repeat("b", 64)
  put := func(action, body string) (string, error) {
    sum := sha256.Sum256([]byte(body))
    return store.put(action, hex.EncodeToString(sum[:]), int64(len(body)), strings.NewReader(body))
  }
  path, err := put(good, "kept")
  if err != nil {
    t.Fatal(err)
  }
  index := filepath.Join(store.path, "overlay", "actions", blocked)
  if err := os.MkdirAll(filepath.Join(index, "child"), 0700); err != nil {
    t.Fatal(err)
  }
  for _, body := range []string{"new", "another", "kept"} {
    if _, err := put(blocked, body); err == nil {
      t.Fatal("unreplaceable index succeeded")
    }
    if usage, err := accountArtifactStore(store); err != nil || usage.PinnedBytes != 4 {
      t.Errorf("pinned bytes after refusing %s = %d, want 4, err=%v", body, usage.PinnedBytes, err)
    }
  }
  if _, location, hit, err := store.get(good); err != nil || !hit || location != path {
    t.Fatalf("published answer: %q %v %v", location, hit, err)
  }
}
