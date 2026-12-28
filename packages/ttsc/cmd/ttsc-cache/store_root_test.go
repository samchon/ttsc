package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestArtifactStoreRoot verifies which directories may hold a store, and which
// identities a put accepts.
//
//  1. Open a store below a file, at a link, and over a file in the place of one
//     of its directories.
//  2. Put with a malformed action, a malformed output and sizes past both ends.
//  3. Require each refusal, and an accepted neighbor.
//
// @evidence contracts/testing.md#behavioral-verification Opens the production store on real directories, and looks for the directories a refused root must not receive.
// @evidence contracts/testing.md#independent-expectations The directory names, 64 lowercase digits and 512 MiB are written out as literals.
// @evidence contracts/testing.md#distinguishing-cases Every refused root and identity differs from an accepted one in one property.
// @evidence contracts/testing.md#execution-ownership The test owns temporary directories and starts no process.
func TestArtifactStoreRoot(t *testing.T) {
  directory := t.TempDir()
  file := filepath.Join(directory, "file")
  if err := os.WriteFile(file, nil, 0600); err != nil {
    t.Fatal(err)
  }
  if store, err := openArtifactStore(filepath.Join(file, "root"), nil); err == nil {
    store.close()
    t.Error("a store opened below a file")
  }
  target, link := filepath.Join(directory, "target"), filepath.Join(directory, "link")
  if err := os.Mkdir(target, 0700); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(target, link); err == nil {
    if store, err := openArtifactStore(link, nil); err == nil || !strings.Contains(err.Error(), "not an ordinary directory") {
      if store != nil {
        store.close()
      }
      t.Errorf("a linked root: %v", err)
    }
    if left, err := os.ReadDir(target); err != nil || len(left) != 0 {
      t.Errorf("a refused root received %v: %v", left, err)
    }
  }
  for _, name := range []string{"base", "base/packs", "base/staging", "overlay", "overlay/bodies", "overlay/actions", "overlay/staging", "receipts"} {
    root := t.TempDir()
    place := filepath.Join(root, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(place), 0700); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(place, nil, 0600); err != nil {
      t.Fatal(err)
    }
    if store, err := openArtifactStore(root, nil); err == nil || !strings.Contains(err.Error(), "aliased or unreadable: "+name) {
      if store != nil {
        store.close()
      }
      t.Errorf("a file in the place of %s: %v", name, err)
    }
  }

  store, err := openArtifactStore(filepath.Join(directory, "new", "root"), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  action, output := strings.Repeat("a", 64), digestBytes([]byte("body"))
  for name, row := range map[string]struct {
    action, output string
    size           int64
  }{
    "action": {action[1:], output, 4},
    "case":   {strings.ToUpper(action), output, 4},
    "output": {action, output[:63] + "g", 4},
    "below":  {action, output, -1},
    "above":  {action, output, 512<<20 + 1},
  } {
    if _, err := store.put(row.action, row.output, row.size, strings.NewReader("body")); err == nil || !strings.Contains(err.Error(), "invalid Go cache put") {
      t.Errorf("%s: %v", name, err)
    }
  }
  if _, err := store.put(action, output, 4, strings.NewReader("body")); err != nil {
    t.Errorf("the accepted put: %v", err)
  }
}
