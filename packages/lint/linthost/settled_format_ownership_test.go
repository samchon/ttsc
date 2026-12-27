package linthost

import (
  "os"
  "path/filepath"
  "testing"
  "time"
)

// TestSettledFormatStoreOwnership verifies that only a project's own file is read and touched.
//
//  1. Read one stored key through the ordinary path and try a malformed file.
//  2. Put a link at either the project file or the enclosing directory.
//  3. Try the read and an unchanged save, then inspect the target's time.
//
// @evidence contracts/testing.md#behavioral-verification The store reads a real serialized key and marks an unchanged store as used.
// @evidence contracts/testing.md#independent-expectations A literal key, two distinct timestamps and the actual file type decide the expected results.
// @evidence contracts/testing.md#distinguishing-cases An ordinary store counts, malformed bytes do not, and neither kind of link grants ownership.
// @evidence contracts/testing.md#execution-ownership All files and link targets are temporary and owned by the unit.
func TestSettledFormatStoreOwnership(t *testing.T) {
  host, key := settledFormat{1}, settledFormat{2}
  data := append(host[:], key[:]...)
  old := time.Unix(1700000000, 0)
  now := old.Add(time.Hour)
  for _, mode := range []string{"ordinary", "malformed", "directory", "file"} {
    t.Run(mode, func(t *testing.T) {
      root := t.TempDir()
      target := filepath.Join(root, "own")
      store := newSettledFormats()
      store.host, store.path = host, target
      body := data
      if mode == "malformed" {
        body = data[:len(data)-1]
      }
      if err := os.WriteFile(target, body, 0600); err != nil {
        t.Fatal(err)
      }
      if err := os.Chtimes(target, old, old); err != nil {
        t.Fatal(err)
      }
      if mode == "file" || mode == "directory" {
        link := filepath.Join(t.TempDir(), "link")
        source := target
        store.path = link
        if mode == "directory" {
          source, store.path = root, filepath.Join(link, "own")
        }
        if err := os.Symlink(source, link); err != nil {
          t.Skipf("cannot create a link: %v", err)
        }
      }
      store.load()
      if hit := store.holds(key); hit != (mode == "ordinary") {
        t.Errorf("hit=%v", hit)
      }
      store.save(now)
      want := old
      if mode == "ordinary" {
        want = now
      }
      if info, err := os.Stat(target); err != nil || !info.ModTime().Equal(want) {
        t.Errorf("target after save: %v %v, want time %v", info, err, want)
      }
    })
  }
}
