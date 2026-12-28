package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "path/filepath"
  "slices"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestInputObservationFollowsLinksAndRenewals verifies which recorded answers
// stand after an edit, a joined replay and a rebuilt Program, for a file that
// is known under several names.
//
// A text left under one name proves the old content of the other, and a lost
// one makes a kept Program unprovable. A contradiction that a join forgets
// certifies output of two disk states.
//
//  1. Read a file by one link and require its text as the proof of the file and
//     of a second link that was only looked up.
//  2. Edit the file and reread it by its own name, then by a link: require the
//     new text everywhere. Retarget the link and require a contradiction.
//  3. Join a replay that saw two texts, and require its failure to stay, also
//     after the first text came back.
//  4. Forget all answers but a copy of the first, also a later one about the same
//     path. Take one back, and require exactly those (samchon/ttsc#2884).
//
// @evidence contracts/testing.md#behavioral-verification Calls the observing filesystem's reads, reread, merge, renewal and adoption, and reads its proofs.
// @evidence contracts/testing.md#independent-expectations The digests are hashed from the authored letters, and the authored links state which names are one file.
// @evidence contracts/testing.md#distinguishing-cases The physical name, the link that was read and the link that was looked up stand apart; an edit differs from a retarget, and a kept answer from an adopted and a forgotten one.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a memory disk with links; it opens no file and starts no process.
func TestInputObservationFollowsLinksAndRenewals(t *testing.T) {
  t.Parallel()
  root := shimtspath.NormalizePath(t.TempDir())
  file := func(name string) shimtspath.RootedFilePath { return shimtspath.RootedFilePath(root + "/" + name) }
  native := func(name string) string { return filepath.Join(root, name) }
  digest := func(text string) string {
    sum := sha256.Sum256([]byte(text))
    return hex.EncodeToString(sum[:])
  }
  expect := func(when string, observed *inputledger.Ledger, texts map[string]string) {
    t.Helper()
    for name, text := range texts {
      proof, failure := observed.Prove(native(name))
      if failure != "" || proof.ReadFile == nil || proof.ReadFile.Hash != digest(text) {
        t.Errorf("%s: %s is proven by %+v, %q; want the text %q", when, name, proof.ReadFile, failure, text)
      }
    }
  }
  open := func() (linkedDisk, *inputledger.Ledger) {
    disk := newLinkedDisk(root)
    disk.files[root+"/second.ts"] = "a"
    disk.links[root+"/second.ts"] = root + "/a.ts"
    observed := inputledger.New(disk)
    observed.ReadFile(file("link.ts"))
    observed.FileExists(file("second.ts"))
    observed.ReadFile(file("b.ts"))
    return disk, observed
  }
  edit := func(disk linkedDisk, text string) {
    for _, name := range []string{"a.ts", "link.ts", "second.ts"} {
      disk.files[root+"/"+name] = text
    }
  }

  disk, observed := open()
  expect("a read link", observed, map[string]string{"link.ts": "a", "a.ts": "a", "second.ts": "a", "b.ts": "b"})
  for _, named := range []string{"a.ts", "link.ts"} {
    edit(disk, "by "+named)
    observed.Reread([]shimtspath.RootedFilePath{file(named)})
    expect("an edit of "+named, observed, map[string]string{"link.ts": "by " + named, "a.ts": "by " + named, "second.ts": "by " + named, "b.ts": "b"})
  }
  disk.links[root+"/link.ts"] = root + "/b.ts"
  observed.Reread([]shimtspath.RootedFilePath{file("link.ts")})
  if _, failure := observed.Prove(native("link.ts")); failure != inputledger.FailureRealpathChanged {
    t.Errorf("a link that leads elsewhere failed with %q", failure)
  }

  disk, observed = open()
  moved := inputledger.New(disk)
  moved.ReadFile(file("b.ts"))
  disk.files[root+"/b.ts"] = "new"
  moved.ReadFile(file("b.ts"))
  observed.Merge(moved)
  if _, failure := observed.Prove(native("b.ts")); failure != inputledger.FailureContentChanged {
    t.Errorf("the contradiction of a joined replay became %q", failure)
  }
  // The first text returns, and an answer that agrees with it proves nothing.
  disk.files[root+"/b.ts"] = "b"
  observed.ReadFile(file("b.ts"))
  if _, failure := observed.Prove(native("b.ts")); failure != inputledger.FailureContentChanged {
    t.Errorf("a contradiction followed by the first text became %q", failure)
  }

  disk = newLinkedDisk(root)
  observed = inputledger.New(disk)
  observed.ReadFile(file("link.ts"))
  configured := observed.Answered()
  observed.ReadFile(file("b.ts"))
  // A resolver asks whether the kept path is a directory, too.
  observed.DirectoryExists(shimtspath.RootedDirectoryPath(root + "/link.ts"))
  replaced := observed.Renew(configured)
  if kept, before := observed.Paths(), replaced.Paths(); !slices.Equal(kept, []string{native("link.ts")}) || !slices.Equal(before, []string{native("link.ts"), native("b.ts")}) {
    t.Errorf("a renewal kept %q of %q", kept, before)
  }
  expect("a kept link", observed, map[string]string{"link.ts": "a", "a.ts": "a"})
  noDirectory := func(ledger *inputledger.Ledger) bool {
    for held := range inputledger.Answers(ledger, nil) {
      if held.Path == native("link.ts") {
        return held.NoDirectory
      }
    }
    return false
  }
  if proof, _ := observed.Prove(native("link.ts")); proof.DirectoryExists != nil || noDirectory(observed) || !noDirectory(replaced) {
    t.Errorf("a renewal kept a later answer about a kept path: %+v", proof)
  }
  observed = replaced
  replaced = observed.Renew(nil)
  observed.Adopt([]string{native("link.ts")}, replaced)
  if adopted := observed.Paths(); !slices.Equal(adopted, []string{native("link.ts")}) {
    t.Errorf("an adoption took %q", adopted)
  }
  expect("an adopted link", observed, map[string]string{"link.ts": "a", "a.ts": "a"})
}
