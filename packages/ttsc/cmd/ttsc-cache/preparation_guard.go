package main

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "time"
)

// A preparation locks a small file beside its partial download through the
// operating system, which frees it when the process ends, however it ends. The
// file itself stays: removing it could let two processes lock two files of one
// name.
const (
  preparationGuardSuffix = ".guard"
  preparationStageSuffix = ".stage"
)

// strayStagingAge is how old an entry without a guard must be before it counts
// as left by a killed process. Its writers finish within minutes.
const strayStagingAge = 24 * time.Hour

// errPreparationHeld reports a guard another preparation holds.
var errPreparationHeld = errors.New("artifact preparation is held by another process")

func preparationGuardPath(name string) string {
  return filepath.ToSlash(filepath.Join("base", "staging", name+preparationGuardSuffix))
}

// holdPreparation locks the guard of one partial download without waiting.
// Closing the returned file frees it.
func holdPreparation(store *artifactStore, name string) (*os.File, error) {
  file, _, err := lockPreparation(store, preparationGuardPath(name), nil)
  return file, err
}

// Distinct packs spend the same capacity (#3562). Hold the root guard from
// before the first accounting walk through publication or staging cleanup.
// Its fixed file sits outside the five populations charged to the receipt.
// Never wait for a pack guard while holding the root guard. Cleanup and
// marker retirement can still take a pack guard alone.
func lockAdmission(store *artifactStore, name string, reserve func() error) (release func(), created bool, err error) {
  admission, _, err := lockPreparation(store, "base/admission.guard", nil)
  if err != nil {
    return nil, false, err
  }
  guard, created, err := lockPreparation(store, preparationGuardPath(name), reserve)
  if err != nil {
    admission.Close()
    return nil, false, err
  }
  return func() {
    guard.Close()
    admission.Close()
  }, created, nil
}

// lockPreparation runs reserve before creating a permanent guard (#3341).
// Only the exclusive creator can use that reservation. If a peer created
// the guard meanwhile, the caller must check publication and reserve again
// under its lock. Cleanup and marker retirement supply no transfer.
func lockPreparation(store *artifactStore, guard string, reserve func() error) (*os.File, bool, error) {
  file, err := store.root.OpenFile(guard, os.O_RDWR, 0600)
  created := false
  if errors.Is(err, os.ErrNotExist) {
    var refusal error
    if reserve != nil {
      refusal = reserve()
    }
    // macOS can report "no such file" for a combined open-or-create
    // racing another creator. Keep the create exclusive.
    if refusal == nil {
      file, err = store.root.OpenFile(guard, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
      created = err == nil
    }
    if refusal != nil || errors.Is(err, os.ErrExist) {
      // A peer's stage can itself have caused the refusal. Give that
      // peer the usual chance to publish before returning a budget error.
      file, err = store.root.OpenFile(guard, os.O_RDWR, 0600)
      if refusal != nil && errors.Is(err, os.ErrNotExist) {
        return nil, false, refusal
      }
    }
  }
  if err != nil {
    if artifactEntryDeletePending(store.root, guard, err) {
      return nil, false, errPreparationHeld
    }
    return nil, false, err
  }
  info, err := store.root.Lstat(guard)
  if err == nil && !info.Mode().IsRegular() {
    err = errors.New("artifact preparation guard is not an ordinary file")
  }
  if err == nil {
    err = lockPreparationGuard(file)
  }
  if err != nil {
    file.Close()
    return nil, false, err
  }
  return file, created, nil
}

// sweepStaging removes what killed processes left in the staging directories,
// so that it does not count toward the storage limit: a partial download whose
// guard is free, and an older entry without a guard. A failure leaves the entry
// to a later preparation.
func sweepStaging(store *artifactStore) {
  for _, directory := range []string{"base/staging", "overlay/staging"} {
    opened, err := store.root.Open(directory)
    if err != nil {
      continue
    }
    // This walk precedes the entry limit in accounting. Bound its memory
    // even when previous preparations have left more entries than allowed.
    for {
      entries, readErr := opened.ReadDir(256)
      for _, entry := range entries {
        child := directory + "/" + entry.Name()
        if strings.HasSuffix(entry.Name(), preparationGuardSuffix) {
          continue
        }
        if name, staged := strings.CutSuffix(entry.Name(), preparationStageSuffix); staged {
          if guard, err := holdPreparation(store, name); err == nil {
            _ = store.root.RemoveAll(child)
            guard.Close()
          }
          continue
        }
        if info, err := store.root.Lstat(child); err == nil && time.Since(info.ModTime()) > strayStagingAge {
          _ = store.root.RemoveAll(child)
        }
      }
      if readErr != nil {
        break
      }
    }
    opened.Close()
  }
}
