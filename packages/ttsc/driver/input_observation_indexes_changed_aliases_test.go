package driver

import (
  "crypto/sha256"
  "fmt"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestInputObservationIndexesChangedAliases verifies that an edit does not
// renormalize unrelated observed paths (samchon/ttsc#3152).
//
//  1. Compare one repeated edit with and without 512 other mixed-case paths.
//  2. Join a new link after the first edit and change the target.
//  3. Renew and adopt that link and check the proof again.
//
// @evidence contracts/testing.md#behavioral-verification The observing filesystem refreshes real path and read proofs. Allocations measure path folding during reread.
// @evidence contracts/testing.md#independent-expectations Only the selected source changes. Every spelling must prove the digest of its new text.
// @evidence contracts/testing.md#distinguishing-cases A large unrelated set accompanies one named source. A new replay and an adoption introduce the same link at different times.
// @evidence contracts/testing.md#execution-ownership This serial unit owns a memory disk and observers. Allocation counts require no time threshold.
func TestInputObservationIndexesChangedAliases(t *testing.T) {
  root := newMemoryProject(t)
  disk := newLinkedDisk(root)
  disk.folds = true
  file := func(name string) tspath.RootedFilePath { return tspath.RootedFilePath(root + "/" + name) }
  moved := []tspath.RootedFilePath{file("a.ts")}
  work := func(count int) float64 {
    fs := inputledger.New(disk)
    fs.ReadFile(moved[0])
    for i := range count {
      name := fmt.Sprintf("Other%d.ts", i)
      disk.files[root+"/"+name] = "unrelated"
      fs.ReadFile(file(name))
    }
    return testing.AllocsPerRun(10, func() { fs.Reread(moved) })
  }
  if small, large := work(0), work(512); large > small+4 {
    t.Errorf("reread normalized unrelated proofs: %.0f vs %.0f allocations", small, large)
  }

  fs := inputledger.New(disk)
  fs.ReadFile(moved[0])
  fs.Reread(moved)
  link := file("link.ts")
  replay := inputledger.New(disk)
  replay.ReadFile(link)
  fs.Merge(replay)
  check := func(text string) {
    t.Helper()
    disk.files[string(link)], disk.files[string(moved[0])] = text, text
    fs.Reread(moved)
    want := fmt.Sprintf("%x", sha256.Sum256([]byte(text)))
    for _, path := range []string{string(link), string(moved[0])} {
      got, failure := fs.Prove(path)
      if failure != "" || got.ReadFile == nil || got.ReadFile.Hash != want {
        t.Errorf("%s did not prove %q: %+v %s", path, text, got.ReadFile, failure)
      }
    }
  }
  check("joined")
  prior := fs.Renew(nil)
  fs.Reread(moved)
  fs.Adopt([]string{string(link)}, prior)
  check("adopted")
}
