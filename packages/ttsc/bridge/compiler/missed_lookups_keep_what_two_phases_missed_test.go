package compiler

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// TestMissedLookupsKeepWhatTwoPhasesMissed verifies a missed path stays known
// for the strongest reader that missed it, and for the member it leads to.
//
// A config miss needs a new command line, a graph miss only a new Program. A
// weaker reason would let a resident host go on with the config it holds.
//
//  1. Remove a file that the Program reached under its physical name, after a
//     lookup through a folder link missed it. Return it, and require the miss.
//  2. Miss a package's file in the graph and its folder in the config. Return
//     both beside another graph miss, and require the config's reason.
//
// @evidence contracts/testing.md#behavioral-verification Builds the members of a loaded Program from recorded misses and asks them about the returned paths.
// @evidence contracts/testing.md#independent-expectations Each verdict and reason follows from which phase is said to have missed which path.
// @evidence contracts/testing.md#distinguishing-cases The link lookup is asked before and after the return, and the package beside a weaker miss that is found first.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over in-memory disks.
func TestMissedLookupsKeepWhatTwoPhasesMissed(t *testing.T) {
  const linkedPart, part = "/project/linked/part.ts", "/project/packages/linked/part.ts"
  const packageFile, packageRoot = "/project/node_modules/added/index.d.ts", "/project/node_modules/added"
  layout := func(names ...string) vfs.FS {
    files := map[string]any{
      "/project/tsconfig.json":           `{"compilerOptions":{"noLib":true,"types":[]},"files":["src/main.ts","src/index.d.ts","packages/linked/part.ts"]}`,
      "/project/src/main.ts":             "export {};\n",
      "/project/src/index.d.ts":          "export {};\n",
      "/project/packages/linked/kept.ts": "export {};\n",
      "/project/linked":                  vfstest.Symlink("/project/packages/linked"),
    }
    for _, name := range names {
      files[name] = "export {};\n"
    }
    return vfstest.FromMap(files, tspath.CaseSensitive)
  }
  whole := layout(part)
  program := loadMemoryProgram(t, whole, "/project/tsconfig.json", false)
  if program.GetSourceFileByPath(part) == nil {
    t.Fatal("the Program lacks the linked part")
  }

  removed := layout()
  members := MissedLookups{Files: []tspath.RootedFilePath{linkedPart}}.Members(program, removed)
  if members.Has(removed, part) || !members.Has(whole, part) {
    t.Error("the return of the linked part was not told from its absence")
  }

  members = MissedLookups{Files: []tspath.RootedFilePath{"/project/src/main.ts", packageFile}}.
    MembersWithConfig(program, whole, MissedLookups{Directories: []tspath.RootedDirectoryPath{packageRoot}})
  if moved, config := members.Recovered(whole, "/project/src/main.ts"); !moved || config {
    t.Errorf("the graph's own miss recovered %v for the config %v", moved, config)
  }
  if moved, config := members.Recovered(layout(part, packageFile), "/project/src/main.ts", packageFile); !moved || !config {
    t.Errorf("the package recovered %v for the config %v, want both", moved, config)
  }
}
