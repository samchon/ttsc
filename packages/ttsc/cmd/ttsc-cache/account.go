package main

import (
  "errors"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

type artifactAccounting struct {
  BaseBytes    int64 `json:"baseBytes"`
  OverlayBytes int64 `json:"overlayBytes"`
  StagingBytes int64 `json:"stagingBytes"`
  PinnedBytes  int64 `json:"pinnedBytes"`
  BaseFiles    int64 `json:"baseFiles"`
  OverlayFiles int64 `json:"overlayFiles"`
  StagingFiles int64 `json:"stagingFiles"`
}

// accountArtifactStore reads bounded rooted metadata for every retained cache
// population. The byte totals are logical file lengths, not free-space or
// physical allocated-byte claims; concurrent writers can change them later.
//
// A concurrent preparation can remove its lock or staged files during the
// walk. Ignore entries that have disappeared or are pending deletion on
// Windows. Enforce the depth, count, size and alias policies on retained work.
func accountArtifactStore(store *artifactStore) (artifactAccounting, error) {
  return accountRetained(store, 0, "", nil)
}

// accountBeforePack counts the population that remains beside the incoming
// pack (#3246). Its declared size already covers each distinct body, including
// intact ones. A repair also replaces directories blocking those destinations.
// Unrelated files in the same pack remain chargeable.
func accountBeforePack(store *artifactStore, pack packageartifacts.Pack, actions []packageartifacts.Action) (artifactAccounting, error) {
  name := pack.Name + "-" + pack.SHA256
  final := "base/packs/" + name
  prefix := final + "/"
  var outputs map[string]bool
  // Reserve both directories, the marker, the permanent guard and each
  // distinct output (#3321, #3341). An existing guard keeps its bytes.
  return accountRetained(store, pack.FileCount+4, preparationGuardPath(name), func(name string) bool {
    if name == final {
      return true
    }
    entry, inside := strings.CutPrefix(name, prefix)
    if !inside {
      return false
    }
    if entry == "bodies" || entry == ".complete" || strings.HasPrefix(entry, ".complete/") {
      return true
    }
    body, inside := strings.CutPrefix(entry, "bodies/")
    if !inside {
      return false
    }
    // A new pack has no bodies to credit. Build this set only for a repair.
    if outputs == nil {
      outputs = make(map[string]bool, pack.FileCount)
      for _, action := range actions {
        if action.Pack == pack.Name {
          outputs[action.OutputID] = true
        }
      }
    }
    id, _, _ := strings.Cut(body, "/")
    return outputs[id]
  })
}

// accountRetained bounds the walk independently of the population that
// will remain after admission. A replacement still costs a directory visit.
// For admission, incoming includes reservedGuard and every replacement.
// Ordinary accounting passes zero, an empty guard name and no coverage.
//
// @evidence contracts/common.md#principled-implementation The permanent guard must fit beside the damaged pack even if transfer fails. Only publication can spend replacement credits.
// @evidence contracts/common.md#clear-and-simple-design The pack owner supplies replacement names. The same walk counts unrelated entries and measures the bytes that stay.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Counts include every listed name for traversal and every surviving entry for storage, including directories.
// @evidence contracts/common.md#meaningful-documentation The reservation describes one snapshot. Other writers can change the store after the walk.
// @evidence contracts/portability.md#os-neutral-implementation Rooted metadata checks use slash-separated store names. The removal check recognizes Windows entries pending deletion.
// @evidence contracts/performance.md#efficient-algorithms Each listed name costs one visit up to the entry limit. Each pinned handle needs one size check.
// @evidence contracts/performance.md#reuse-equivalent-work The walk shares each surviving entry's metadata across both admission checks. A later preparation needs a fresh snapshot.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each of at most five directory levels holds one handle and batches of 256 entries. Each walk closes its handle on return.
func accountRetained(store *artifactStore, incoming int, reservedGuard string, covered func(string) bool) (artifactAccounting, error) {
  var result artifactAccounting
  var entries, retained, replacements int
  var walk func(string, *os.File, int, *int64, *int64) error
  walk = func(directory string, parent *os.File, depth int, bytes, files *int64) error {
    if depth > 4 {
      return errors.New("artifact storage exceeds directory depth policy")
    }
    opened, err := store.root.Open(directory)
    if artifactEntryRemoved(store.root, parent, directory, err) {
      return nil
    }
    if err != nil {
      return err
    }
    defer opened.Close()
    for {
      batch, readErr := opened.ReadDir(256)
      if len(batch) != 0 && store.accountingListed != nil {
        store.accountingListed(directory)
      }
      for _, entry := range batch {
        entries++
        if entries > store.maxEntries {
          return errors.New("artifact storage exceeds entry count policy")
        }
        child := filepath.ToSlash(filepath.Join(directory, entry.Name()))
        info, err := store.root.Lstat(child)
        if artifactEntryRemoved(store.root, opened, child, err) {
          continue
        }
        if err != nil {
          return err
        }
        replaced := covered != nil && covered(child)
        if replaced {
          replacements++
        } else if child != reservedGuard {
          retained++
        }
        if info.IsDir() && info.Mode()&os.ModeSymlink == 0 {
          if err := walk(child, opened, depth+1, bytes, files); err != nil {
            return err
          }
        } else if info.Mode().IsRegular() {
          if info.Size() < 0 || info.Size() > 1<<40 || *bytes > (1<<50)-info.Size() {
            return fmt.Errorf("artifact storage has an invalid file size: %s", child)
          }
          if !replaced {
            *bytes += info.Size()
            *files += 1
          }
        } else {
          return fmt.Errorf("artifact storage contains an aliased or unknown entry: %s", child)
        }
      }
      if errors.Is(readErr, io.EOF) {
        return nil
      }
      if readErr != nil {
        return readErr
      }
    }
  }
  for _, part := range []struct {
    path  string
    bytes *int64
    files *int64
  }{
    {"base/packs", &result.BaseBytes, &result.BaseFiles},
    {"base/staging", &result.StagingBytes, &result.StagingFiles},
    {"overlay/bodies", &result.OverlayBytes, &result.OverlayFiles},
    {"overlay/actions", &result.OverlayBytes, &result.OverlayFiles},
    {"overlay/staging", &result.StagingBytes, &result.StagingFiles},
  } {
    if err := walk(part.path, nil, 0, part.bytes, part.files); err != nil {
      return artifactAccounting{}, err
    }
  }
  // A failed download leaves the guard and all the damaged entries (#3383).
  // An existing guard already occupies the slot excluded from both counts.
  guardFits := reservedGuard == "" || retained+replacements < store.maxEntries
  if !guardFits || incoming > store.maxEntries-retained {
    return artifactAccounting{}, errors.New("artifact storage exceeds entry count policy")
  }
  for _, pinned := range store.pins {
    info, err := pinned.file.Stat()
    if err != nil || !info.Mode().IsRegular() || info.Size() < 0 || result.PinnedBytes > (1<<50)-info.Size() {
      return artifactAccounting{}, errors.New("artifact pinned body accounting failed")
    }
    result.PinnedBytes += info.Size()
  }
  return result, nil
}
