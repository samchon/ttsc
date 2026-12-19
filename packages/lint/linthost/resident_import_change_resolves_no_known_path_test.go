package linthost

import (
  "path/filepath"
  "testing"
)

// TestResidentImportChangeResolvesNoKnownPath verifies an edit that rebuilds
// the Program resolves the physical path of no file it already had (#2174).
//
//  1. Load a project, partition its files and count the path lookups.
//  2. Import a file the Program already holds, then a new file beside it.
//  3. Require no directory and only the new file to be resolved, and the
//     partition to hold every file.
//
// @evidence contracts/testing.md#behavioral-verification A resident Program takes real edits through its update path before each partition.
// @evidence contracts/testing.md#independent-expectations The fixture has one source directory, and the second edit adds one file.
// @evidence contracts/testing.md#distinguishing-cases An import of a known file, which rebuilds the Program alone, contrasts with one that also adds a member.
// @evidence contracts/testing.md#execution-ownership One in-process Program over a temporary project.
func TestResidentImportChangeResolvesNoKnownPath(t *testing.T) {
  root := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true},"files":["src/a.ts","src/b.ts"]}`)
  main := filepath.Join(root, "src", "a.ts")
  writeFile(t, main, "export const a = 1;\n")
  writeFile(t, filepath.Join(root, "src", "b.ts"), "export const b = 1;\n")
  p, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || p == nil {
    t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
  }
  defer p.close()
  partition := func() int { return len(p.partitionWorkspaceLintSources(nil).consumer) }
  if files := partition(); files != 2 || p.physicalPaths.work.directories == 0 {
    t.Fatalf("partitioned %d files after %+v", files, p.physicalPaths.work)
  }
  before := p.physicalPaths.work

  writeFile(t, main, "import { b } from \"./b\";\nexport const a = b;\n")
  if p.applyChange(main) {
    t.Fatal("an import change reused the Program structure")
  }
  // The edited file is the one an event named.
  if files, work := partition(), p.physicalPaths.work; files != 2 || work.directories != before.directories || work.files > before.files+1 {
    t.Fatalf("partitioned %d files; lookups went from %+v to %+v", files, before, work)
  }
  before = p.physicalPaths.work

  writeFile(t, filepath.Join(root, "src", "c.ts"), "export const c = 1;\n")
  writeFile(t, main, "import { c } from \"./c\";\nexport const a = c;\n")
  if p.applyChange(main) {
    t.Fatal("an import change reused the Program structure")
  }
  p.prepareWorkspacePaths()
  if work := p.physicalPaths.work; work.directories != before.directories || work.files > before.files+2 {
    t.Fatalf("lookups went from %+v to %+v", before, work)
  }
}
