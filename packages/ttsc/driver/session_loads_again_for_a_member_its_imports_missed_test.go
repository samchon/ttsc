package driver

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// hidingDisk is a memoryFS on which no question for a file or a directory finds
// one path, although a listing shows it. The path counts as it is spelled.
type hidingDisk struct {
  *memoryFS
  hidden *string
}

func (d hidingDisk) FileExists(path shimtspath.RootedFilePath) bool {
  return string(path) != *d.hidden && d.memoryFS.FileExists(path)
}

func (d hidingDisk) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  return string(path) != *d.hidden && d.memoryFS.DirectoryExists(path)
}

// TestSessionLoadsAgainForAMemberItsImportsMissed verifies a file whose name an
// import asked for was gone while a resident Program resolved it is not taken
// for unchanged because its text is (samchon/ttsc#2884).
//
// An update in place keeps every resolution. So the import of such a file stays
// unresolved, and each later answer repeats an error that the disk disproves.
//
//  1. Load a project whose resolver does not find the directory of one member, or
//     the spelling an import has of it on a disk that ignores case. The config
//     lists the member, so the Program holds it. While the directory is gone, the
//     session follows an edit of the member and holds its text.
//  2. Let the resolver find it: the session refuses the edit and says that it
//     does not hold the file. A file beside it is not affected.
//  3. Reconstruct the Program by an edit that adds an import: the member is as
//     any other again.
//  4. Reconstruct it once more while the name is hidden: the session knows that
//     from the reconstruction too. A Program whose plugin projects sources is
//     reconstructed through a record of its own, which joins the first only when
//     the Program is checked (samchon/ttsc#2925).
//
// @evidence contracts/testing.md#behavioral-verification Session.Accepts, Holds and ApplyAll run on loaded Programs, and the import's error is read from the compiler.
// @evidence contracts/testing.md#independent-expectations The authored disk says when the member can be found, and TypeScript's code for a missing module says what the Program resolved.
// @evidence contracts/testing.md#distinguishing-cases A directory that was gone, and a spelling that was gone after the member's own was found; a hidden, a returned and an unaffected member, after a load and after a reconstruction, of a Program with one record and with two.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a project in memory.
func TestSessionLoadsAgainForAMemberItsImportsMissed(t *testing.T) {
  t.Parallel()
  const cannotFindModule = 2307
  const text = "export const value: number = 1;\n"
  for _, c := range []struct {
    name, member, gone, spelled string
    folds, projects             bool
  }{
    {"directory", "src/nested/index.ts", "/src/nested", "./nested", false, false},
    {"spelling", "src/value.ts", "/src/Value.ts", "./Value", true, false},
    {"directory of a projecting Program", "src/nested/index.ts", "/src/nested", "./nested", false, true},
    {"spelling of a projecting Program", "src/value.ts", "/src/Value.ts", "./Value", true, true},
  } {
    root := newMemoryProject(t)
    memoryDisk(root).folds = c.folds
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", memoryConfig)
    value, beside := write(c.member, text), write("src/beside.ts", "export {};\n")
    imports := "import { value } from \"" + c.spelled + "\";\n"
    const reads = "export const read: number = value;\n"
    reader := write("src/reader.ts", imports+reads)

    hidden := root + c.gone
    overlay := NewOverlayFS(compilerFS(hidingDisk{memoryDisk(root), &hidden}))
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: overlay, LinkedPlugins: &[]PluginEntry{}})
    if err != nil || program == nil {
      t.Fatalf("%s: load: %v %v", c.name, diagnostics, err)
    }
    if c.projects {
      // A load gives a Program this second record only below a snapshot document.
      program.sourceInputs = inputledger.New(program.inputObserver.FS)
    }
    session := NewSessionFromProgram(root, overlay, program)
    t.Cleanup(func() { session.Close() })
    expect := func(step string, resolved, current bool) {
      t.Helper()
      if missing := containsCode(session.Program().Diagnostics(), cannotFindModule); missing == resolved {
        t.Errorf("%s: %s: the import is resolved: %t, want %t", c.name, step, !missing, resolved)
      }
      if accepted := session.Accepts(value); accepted != current {
        t.Errorf("%s: %s: an edit of the member is accepted: %t, want %t", c.name, step, accepted, current)
      }
      if member, same := session.Holds(value, text); !member || same != current {
        t.Errorf("%s: %s: member %t, same %t, want %t", c.name, step, member, same, current)
      }
      if member, same := session.Holds(beside, "export {};\n"); !member || !same || !session.Accepts(beside) {
        t.Errorf("%s: %s: the file beside it is affected: member %t, same %t", c.name, step, member, same)
      }
    }
    // Where the disk ignores case, the member's own name answers for the hidden
    // spelling as soon as the load is over.
    expect("hidden", false, !c.folds)
    hidden = ""
    expect("returned", false, false)

    // reconstruct edits the reader in a way that no update in place can follow.
    reconstruct := func(source string) {
      t.Helper()
      write("src/reader.ts", source)
      if _, loads := session.ApplyAll([]SessionEdit{{Path: reader, Content: source}}); loads != 1 {
        t.Fatalf("%s: %d reconstructions, want 1", c.name, loads)
      }
    }
    reconstruct(imports + "import \"./beside\";\n" + reads)
    expect("reconstructed", true, true)
    hidden = root + c.gone
    reconstruct(imports + reads)
    expect("hidden during a reconstruction", false, !c.folds)
    hidden = ""
    expect("returned after a reconstruction", false, false)
  }
}
