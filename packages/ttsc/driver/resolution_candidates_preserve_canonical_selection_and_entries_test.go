package driver

import (
  "maps"
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestResolutionCandidatesPreserveCanonicalSelectionAndEntries verifies
// appendResolutionPaths skips directly selected targets while keeping
// unselected files and directory-entry proofs intact.
//
// Indexing selected resolution targets once per group replaces repeated linear
// scans and redundant observer locks per candidate. The indexed path must still
// omit a selected non-alias target, retain unselected observed candidates, and
// preserve DirectoryEntries when directory listing was observed.
//
//  1. Create a temporary directory with a selected target file and an unselected sibling file.
//  2. Observe both files and their parent directory through a ledger.
//  3. Call appendResolutionPaths with the selected file and assert the selected file is omitted while the unselected sibling and directory-entry proof are recorded.
//  4. Observe a link and its target in memory, select each in turn, and require the link to count by its identity alone.
//
// @evidence contracts/testing.md#behavioral-verification appendResolutionPaths omits the directly selected target, keeps the unselected observed file, and records DirectoryEntries=true for the observed parent directory.
// @evidence contracts/testing.md#independent-expectations Expected retained and omitted paths and DirectoryEntries flags come from the concrete temporary directory layout created by the test.
// @evidence contracts/testing.md#distinguishing-cases Passing one selected file alongside an unselected sibling and an enumerated directory distinguishes selected-target suppression, ordinary candidate retention, and directory-entry proof propagation.
// @evidence contracts/testing.md#execution-ownership TestResolutionCandidatesPreserveCanonicalSelectionAndEntries is a selectable native Go unit entry. It creates temporary files in t.TempDir() and invokes a ledger and appendResolutionPaths in-process without starting a compiler Program or external process.
func TestResolutionCandidatesPreserveCanonicalSelectionAndEntries(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatalf("eval temp dir: %v", err)
  }
  dir := filepath.Join(root, "pkg")
  if err := os.MkdirAll(dir, 0o755); err != nil {
    t.Fatalf("mkdir %s: %v", dir, err)
  }
  selected := filepath.Join(dir, "index.ts")
  unselected := filepath.Join(dir, "fallback.ts")
  if err := os.WriteFile(selected, []byte("export const a = 1;\n"), 0o644); err != nil {
    t.Fatalf("write selected: %v", err)
  }
  if err := os.WriteFile(unselected, []byte("export const b = 2;\n"), 0o644); err != nil {
    t.Fatalf("write unselected: %v", err)
  }

  fs := DefaultFS()
  observer := inputledger.New(fs)
  _, _ = observer.ReadFile(shimtspath.RootedFilePathFromAbsolute(selected))
  _, _ = observer.ReadFile(shimtspath.RootedFilePathFromAbsolute(unselected))
  _ = observer.GetAccessibleEntries(shimtspath.RootedDirectoryPathFromAbsolute(dir))

  caseSensitivity := shimvfs.CaseSensitivityOf(fs)
  var flat []ProgramResolutionInput
  keys := appendResolutionPaths(nil, root, observer, []string{selected}, caseSensitivity, &flat)

  selectedKey := TransformOutputKey(root, selected)
  unselectedKey := TransformOutputKey(root, unselected)
  foundSelected := false
  foundUnselected := false
  for _, key := range keys {
    if key == selectedKey {
      foundSelected = true
    }
    if key == unselectedKey {
      foundUnselected = true
    }
  }
  if foundSelected {
    t.Fatalf("expected directly selected target %q to be omitted from resolution candidates: %v", selectedKey, keys)
  }
  if !foundUnselected {
    t.Fatalf("expected unselected candidate %q to be retained in %v", unselectedKey, keys)
  }

  canonicalDir := canonicalResolutionPath(dir, caseSensitivity)
  foundDirEntries := false
  for _, item := range flat {
    if canonicalResolutionPath(item.Path, caseSensitivity) == canonicalDir && item.DirectoryEntries {
      foundDirEntries = true
    }
  }
  if !foundDirEntries {
    t.Fatalf("expected DirectoryEntries=true for observed directory %q in %+v", dir, flat)
  }

  // A link to the selected target counts only by where it leads, whichever of
  // the two names was selected. Every other input counts by its content.
  base := shimtspath.NormalizePath(root)
  for _, row := range []struct {
    selected string
    want     map[string]bool
  }{
    {"a.ts", map[string]bool{"link.ts": true, "b.ts": false}},
    {"link.ts", map[string]bool{"link.ts": true, "a.ts": false, "b.ts": false}},
    {"b.ts", map[string]bool{"link.ts": false, "a.ts": false}},
  } {
    links := inputledger.New(newLinkedDisk(base))
    for _, name := range []string{"link.ts", "a.ts", "b.ts"} {
      links.FileExists(shimtspath.RootedFilePath(base + "/" + name))
    }
    var inputs []ProgramResolutionInput
    appendResolutionPaths(nil, root, links, []string{base + "/" + row.selected}, shimtspath.CaseSensitive, &inputs)
    got := map[string]bool{}
    for _, input := range inputs {
      got[filepath.Base(input.Path)] = input.IdentityOnly
    }
    if !maps.Equal(got, row.want) {
      t.Errorf("%s selected: inputs by identity alone %v, want %v", row.selected, got, row.want)
    }
  }
}
