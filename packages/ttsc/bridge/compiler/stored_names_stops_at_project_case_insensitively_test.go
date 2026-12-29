package compiler

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

type listingCountingFS struct {
  innervfs.FS
  listed []tspath.RootedDirectoryPath
}

func (c *listingCountingFS) GetAccessibleEntries(path tspath.RootedDirectoryPath) innervfs.Entries {
  c.listed = append(c.listed, path)
  return c.FS.GetAccessibleEntries(path)
}

// TestStoredNamesStopsAtProjectRootCaseInsensitively verifies that
// storedNames.differ stops walking upward at the project directory even when
// the source path spells the project prefix in a different letter case on a
// case-insensitive filesystem.
//
//  1. Build a case-insensitive in-memory VFS with /Work/App/src/a.ts.
//  2. Construct storedNames anchored at /Work/App and query /work/app/src/a.ts.
//  3. Require differ to return false and never list ancestor folders above
//     /Work/App (work-count guard on GetAccessibleEntries).
//
// @evidence contracts/testing.md#behavioral-verification Exercises storedNames.differ directly against an in-memory case-insensitive VFS recording every directory listing.
// @evidence contracts/testing.md#independent-expectations The project folder and its ancestors are outside rename scope regardless of prefix letter case, so differ must stop at /Work/App and return false.
// @evidence contracts/testing.md#distinguishing-cases Contrasts a case-different project prefix (must not trigger a rename or list ancestors) against an actual case mismatch inside the project (/work/app/src/A.ts).
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over vfstest.FromMap with no disk or process IO.
func TestStoredNamesStopsAtProjectRootCaseInsensitively(t *testing.T) {
  base := vfstest.FromMap(map[string]any{
    "/Work/App/src/a.ts": "export const x = 1;\n",
  }, tspath.CaseInsensitive)
  counting := &listingCountingFS{FS: base}

  names := newStoredNames(counting, tspath.RootedDirectoryPath("/Work/App"))
  if names.differ(tspath.RootedFilePath("/work/app/src/a.ts")) {
    t.Fatalf("differ climbed above project root on case-different prefix; listed=%v", counting.listed)
  }
  for _, dir := range counting.listed {
    if dir == tspath.RootedDirectoryPath("/") || dir == tspath.RootedDirectoryPath("/work") || dir == tspath.RootedDirectoryPath("/Work") {
      t.Fatalf("storedNames listed ancestor folder %q above project root", dir)
    }
  }
  if !names.differ(tspath.RootedFilePath("/work/app/src/A.ts")) {
    t.Fatal("differ failed to detect actual case difference inside project")
  }
}
