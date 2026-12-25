package linthost

import (
  "path/filepath"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// hidingFS is the disk, on which no question finds the directory `nested` or
// the file of the linked package under the link's name, although both are read
// and listed.
type hidingFS struct {
  vfs.FS
  hides *bool
}

func (fs hidingFS) FileExists(path shimtspath.RootedFilePath) bool {
  return !(*fs.hides && strings.HasSuffix(string(path), "/node_modules/linked/value.ts")) && fs.FS.FileExists(path)
}

func (fs hidingFS) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  return !(*fs.hides && strings.HasSuffix(string(path), "/nested")) && fs.FS.DirectoryExists(path)
}

// TestResidentProgramResolvesAgainForAMemberItMissed verifies a resident lint
// host gives a file that its imports did not find, and find by now, a new
// Program, although the file's text is the one it parsed (samchon/ttsc#2884).
//
// A save without a change keeps the generation, and an update keeps every
// resolution. So the import of such a file stayed unresolved, and lint repeated
// an error that the disk disproves.
//
//  1. Load a project whose resolver does not find the directory of a local file
//     and the file of a linked package. The config lists both files, so the
//     Program holds their texts. While they stay hidden, applying either keeps
//     the generation.
//  2. Ask what became of each once the resolver finds it: the host says moved.
//  3. Apply one after a remembered generation: the Program is reconstructed and
//     its report is clean. Put the generation back, and the same holds again.
//  4. Apply it once more: the text and every lookup are as the Program has them,
//     so the generation stays.
//
// @evidence contracts/testing.md#behavioral-verification loadProgram, applyChange, rememberGeneration and membershipAnswer run over files on disk; the generation, the answers and the compiler's report are observed.
// @evidence contracts/testing.md#independent-expectations The authored filesystem says when a file can be found, and TypeScript reports a missing module exactly while it cannot.
// @evidence contracts/testing.md#distinguishing-cases A hidden and a returned file, one in a directory of its own and one behind a package link, and a generation that is put back.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project; no process starts.
func TestResidentProgramResolvesAgainForAMemberItMissed(t *testing.T) {
  // The link leads to a physical path, which has to be the one the config names.
  root := realProjectPath(t.TempDir())
  local, linked := filepath.Join(root, "nested", "index.ts"), filepath.Join(root, "packages", "linked", "value.ts")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true,"types":[],"module":"esnext","moduleResolution":"bundler"},"files":["main.ts","nested/index.ts","packages/linked/value.ts"]}`)
  writeFile(t, filepath.Join(root, "main.ts"), "import { value } from \"./nested\";\nimport { value as linked } from \"linked\";\nexport const total: number = value + linked;\n")
  writeFile(t, filepath.Join(root, "packages", "linked", "package.json"), `{"name":"linked","types":"./value.ts"}`)
  for _, file := range []string{local, linked} {
    writeFile(t, file, "export const value: number = 1;\n")
  }
  linkWorkspaceDirectory(t, filepath.Join(root, "node_modules", "linked"), filepath.Dir(linked))

  hides := true
  prog, diags, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true, recordLookups: true, fs: hidingFS{osvfs.FS(), &hides}})
  if err != nil || len(diags) != 0 {
    t.Fatalf("loadProgram: %v %+v", err, diags)
  }
  t.Cleanup(prog.close)
  host := residentCheckState{program: prog}
  if found := len(prog.programDiagnostics()); found != 2 {
    t.Fatalf("%d diagnostics, want one for each import", found)
  }
  missed := prog.tsProgram
  for _, file := range []string{local, linked} {
    if !prog.applyChange(file) || prog.tsProgram != missed {
      t.Errorf("%s is still hidden, and applying it replaced the generation", file)
    }
  }

  hides = false
  for _, file := range []string{local, linked} {
    if answer := host.membershipAnswer([]string{file}); answer != membershipMoved {
      t.Errorf("%s was missed: answered %q", file, answer)
    }
  }
  for _, file := range []string{local, linked} {
    putBack := prog.rememberGeneration()
    if prog.applyChange(file) || prog.tsProgram == missed {
      t.Errorf("%s was missed, and applying it kept the resolutions", file)
    }
    if reported := prog.programDiagnostics(); len(reported) != 0 {
      t.Errorf("%s: %d diagnostics after another resolution", file, len(reported))
    }
    if generation := prog.tsProgram; !prog.applyChange(file) || prog.tsProgram != generation {
      t.Errorf("%s was found, and applying it replaced the generation again", file)
    }
    putBack()
    if prog.tsProgram != missed {
      t.Fatal("the generation was not put back")
    }
  }
}
