package driver

import (
  "encoding/json"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

type directoryLinkDisk struct {
  linkedDisk
  children map[string]struct{}
}

func (d *directoryLinkDisk) GetAccessibleEntries(directory tspath.RootedDirectoryPath) vfs.Entries {
  return vfs.Entries{Directories: []string{"a", "b"}, Symlinks: d.children}
}

// TestInputReplayTracksDirectoryLinks verifies that equal names still require
// the link information that decides which physical roots are visited (#3551).
//
//  1. Record two ordinary children and replay the unchanged directory.
//  2. Change a returned map, then withhold link information.
//  3. Supply different link answers from the source and compiler observers.
//  4. Retarget a known link while preserving all names.
//
// @evidence contracts/testing.md#behavioral-verification Both Program replay methods and the joined observation proof consume real compiler filesystem predicates.
// @evidence contracts/testing.md#independent-expectations The disk supplies two fixed child names and independently editable link sets and physical targets.
// @evidence contracts/testing.md#distinguishing-cases A known empty set, unknown links, a new link and a moved target have separate checks. An unchanged target permits reuse.
// @evidence contracts/testing.md#execution-ownership Go discovers this in-package unit. A private memory filesystem requires no symlink privileges.
func TestInputReplayTracksDirectoryLinks(t *testing.T) {
  t.Parallel()
  root := tspath.NormalizePath(t.TempDir())
  folder := tspath.RootedDirectoryPath(root)
  disk := &directoryLinkDisk{linkedDisk: newLinkedDisk(root), children: map[string]struct{}{}}
  program := &Program{inputObserver: inputledger.New(disk), sourceInputs: inputledger.New(disk)}
  listing := program.inputObserver.GetAccessibleEntries(folder)
  if !program.InputsAreCurrent(disk) {
    t.Fatal("an unchanged directory listing refused reuse")
  }
  listing.Symlinks["a"] = struct{}{}
  if program.InputsAreCurrent(disk) || program.InputsAreCurrentAfter(disk, root) {
    t.Error("directory replay accepted a new sibling link with unchanged names")
  }
  observations, complete := program.CompilerObservations()
  if !complete {
    t.Fatal("replay changed the original proof")
  }
  encoded, err := json.Marshal(observations[filepath.Clean(root)])
  if err != nil {
    t.Fatal(err)
  }
  var wire struct {
    Links []string `json:"directoryLinks"`
  }
  if err := json.Unmarshal(encoded, &wire); err != nil || wire.Links == nil || len(wire.Links) != 0 {
    t.Errorf("the known empty link set did not reach the consumer: %s", encoded)
  }
  disk.children = nil
  if program.InputsAreCurrent(disk) {
    t.Error("directory replay equated unknown links with a known empty set")
  }
  program.sourceInputs.GetAccessibleEntries(folder)
  if _, complete := program.CompilerObservations(); complete {
    t.Error("different link answers formed a complete input proof")
  }
  disk.children = map[string]struct{}{"a": {}}
  disk.links[root+"/a"] = root + "/b"
  program = &Program{inputObserver: inputledger.New(disk)}
  program.inputObserver.GetAccessibleEntries(folder)
  program.inputObserver.Realpath(tspath.RootedPath(root + "/a"))
  if !program.InputsAreCurrent(disk) {
    t.Error("a stable sibling link refused reuse")
  }
  disk.links[root+"/a"] = root + "/other"
  if program.InputsAreCurrentAfter(disk, root) {
    t.Error("a changed sibling target retained the old root selection")
  }
}
