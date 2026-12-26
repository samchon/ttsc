package main

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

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
  defer func() {
    if store != nil {
      store.close()
    }
  }()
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
    // Windows can refuse to move a directory with an open body. Keep
    // the pin when possible, otherwise repeat after ending its lifetime.
    root := store.path
    err = store.close()
    store = nil
    if err != nil {
      t.Fatal(err)
    }
    if err := os.Rename(dir, dir+".copy"); err != nil {
      t.Fatal(err)
    }
    store, err = openArtifactStore(root, &manifest)
    if err != nil {
      t.Fatal(err)
    }
  }
  check("absent directory", false, false)
  if err := os.Symlink("bodies.copy", dir); err == nil {
    check("linked directory", false, true)
  }
}
