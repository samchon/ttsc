package compiler

import (
  "maps"
  "slices"
  "testing"

  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
  "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// listedFolders is a disk that only lists folders, by the names it stores.
type listedFolders struct {
  vfs.FS
  folders map[tspath.RootedDirectoryPath]vfs.Entries
}

func (d listedFolders) GetAccessibleEntries(folder tspath.RootedDirectoryPath) vfs.Entries {
  return d.folders[folder]
}

// TestAProgramWithoutAConfigHasNothingToList verifies the name of a source is
// compared with the disk on any root, and decides nothing where no config
// selected the source.
//
// A command line names its files itself. A load after a change of letter case
// would name them as before, so it would find nothing new for each save.
//
//  1. Compare names below the project, beside it and on another drive.
//  2. Load a file named on the command line in another letter case than the disk
//     stores, and require its name to stay.
//  3. Require the inputs of its resolutions to be the ones it was given.
//
// @evidence contracts/testing.md#behavioral-verification Asks the comparison of stored names, its owner and the input list over an in-memory Program.
// @evidence contracts/testing.md#independent-expectations Stored and asked names and each verdict are written in the case.
// @evidence contracts/testing.md#distinguishing-cases The same letter case difference below the project, above it and on another drive separates the walk's two ends. A name with a long s is no other letter case of one with s, although Unicode folds both.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over in-memory disks.
func TestAProgramWithoutAConfigHasNothingToList(t *testing.T) {
  names := newStoredNames(listedFolders{folders: map[tspath.RootedDirectoryPath]vfs.Entries{
    "c:/project": {Files: []string{"Own.ts", "same.ts", "\u017Ftays.ts"}},
    "d:/":        {Directories: []string{"lib", "Moved"}},
    "d:/lib":     {Files: []string{"Item.ts", "same.ts"}},
    "d:/moved":   {Files: []string{"same.ts"}},
  }}, "c:/project")
  for name, want := range map[tspath.RootedFilePath]bool{
    "c:/project/own.ts":  true,
    "c:/project/same.ts": false,
    // The disk stores this name with a long s, which is another file.
    "c:/project/stays.ts": false,
    "d:/lib/item.ts":      true,
    "d:/lib/same.ts":      false,
    "d:/lib/absent.ts":    false,
    "d:/moved/same.ts":    true,
  } {
    if got := names.differ(name); got != want {
      t.Errorf("%s differs from its stored name: %v, want %v", name, got, want)
    }
  }

  disk := vfstest.FromMap(map[string]any{"/project/Main.ts": "export {};\n"}, tspath.CaseInsensitive)
  parsed := tsoptions.ParseCommandLine([]string{"main.ts", "--noLib"}, disk, "/project")
  program, err := innercompiler.NewProgram(t.Context(), NewProgramOptions(parsed, innercompiler.NewCompilerHost(disk, "/compiler", nil, nil, nil), false))
  if err != nil {
    t.Fatal(err)
  }
  main := program.GetSourceFile("/project/main.ts")
  if main == nil || main.FileName() != "/project/main.ts" {
    t.Fatalf("the command line loaded %v", program.GetSourceFiles())
  }
  if !newStoredNames(disk, "/project").differ(main.FileName()) {
    t.Fatal("the disk does not store another name")
  }
  respelled := MissedLookups{}.Members(program, disk).Respelled(program, disk)
  if respelled.Has(main) {
    t.Error("a file named on the command line would be named otherwise by a load")
  }
  inputs := MissedLookups{}.ResolutionInputs(program, program.CommandLine(), disk, []tspath.RootedFilePath{"/project/package.json"})
  if got := slices.Collect(maps.Keys(inputs)); !slices.Equal(got, []tspath.PathKey{"/project/package.json"}) {
    t.Errorf("the resolutions read %v", got)
  }
}
