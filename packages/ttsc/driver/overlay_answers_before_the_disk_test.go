package driver

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestOverlayAnswersBeforeTheDisk verifies which text a resident host's
// compiler reads while an editor or a caller holds a newer one.
//
// The editor removes a buffer it closes and renews the disk before each rebuild.
// A buffer that stays, or a remembered answer that is not forgotten, gives the
// compiler a file that no longer exists.
//
//  1. Over a memory disk under each case policy, set, replace and remove a buffer
//     and compare every answer with the disk's.
//  2. Change the disk below remembered answers: require the old answer until
//     Renew and the new one after it, with the buffers kept.
//
// @evidence contracts/testing.md#behavioral-verification Calls the overlay's own writes and the reads the compiler makes, over the production metadata cache.
// @evidence contracts/testing.md#independent-expectations The authored texts and the disk's declared case policy state each answer.
// @evidence contracts/testing.md#distinguishing-cases An empty buffer, a buffer without a file, another letter case, a spelling with a parent segment, a removed buffer, and a disk change before and after Renew differ.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a memory disk; it touches no file and starts no process.
func TestOverlayAnswersBeforeTheDisk(t *testing.T) {
  t.Parallel()
  const saved, created, other = "/project/saved.ts", "/project/created.ts", "/project/Saved.TS"
  for _, folds := range []bool{false, true} {
    disk := &memoryFS{files: map[string]string{saved: "disk"}, folds: folds}
    overlay := NewOverlayFS(compilerFS(disk))
    expect := func(label, path, text string, exists bool) {
      t.Helper()
      file := tspath.RootedFilePath(path)
      read, ok := overlay.ReadFile(file)
      if read != text || ok != exists || overlay.FileExists(file) != exists {
        t.Errorf("folds=%v %s: %s reads %q, %v, exists %v; want %q, %v", folds, label, path, read, ok, overlay.FileExists(file), text, exists)
      }
    }
    expect("no buffer", saved, "disk", true)
    if text, held := overlay.Get(saved); held {
      t.Errorf("folds=%v: a file without a buffer holds %q", folds, text)
    }

    overlay.Set(saved, "first")
    overlay.Set("/project/sub/../saved.ts", "")
    expect("an empty buffer", saved, "", true)
    if folds {
      expect("another letter case", other, "", true)
    } else {
      expect("another letter case", other, "", false)
    }
    overlay.Unset(other)
    if _, held := overlay.Get(saved); held == folds {
      t.Errorf("folds=%v: removing %s left a buffer %v", folds, other, held)
    }
    overlay.Unset(saved)
    expect("a removed buffer", saved, "disk", true)

    expect("nothing", created, "", false)
    overlay.Set(created, "unsaved")
    expect("a buffer without a file", created, "unsaved", true)
    overlay.Unset(created)
    overlay.Set(saved, "buffer")
    disk.write(created, "made")
    if overlay.FileExists(created) {
      t.Errorf("folds=%v: the disk was asked again before Renew", folds)
    }
    overlay.Renew()
    expect("a created file", created, "made", true)
    expect("a buffer across Renew", saved, "buffer", true)
  }
}
