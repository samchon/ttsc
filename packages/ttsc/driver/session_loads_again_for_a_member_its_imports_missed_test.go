package driver

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// hidingDisk is a memoryFS on which a resolution does not find one file that a
// listing and a read do.
type hidingDisk struct {
  *memoryFS
  hidden *string
}

func (d hidingDisk) FileExists(path shimtspath.RootedFilePath) bool {
  return string(path) != *d.hidden && d.memoryFS.FileExists(path)
}

// TestSessionLoadsAgainForAMemberItsImportsMissed verifies a file that was gone
// while a resident Program resolved its imports is not taken for unchanged
// because its text is (samchon/ttsc#2884).
//
// An update in place keeps every resolution. So the import of such a file stays
// unresolved, and each later answer repeats an error that the disk disproves.
//
//  1. Load a project while the resolver does not find one member. While that
//     lasts, the session follows an edit of the member and holds its text.
//  2. Let the resolver find it: the session refuses the edit and says that it
//     does not hold the file. A file beside it is not affected.
//  3. Reconstruct the Program by an edit that adds an import: the member is as
//     any other again.
//  4. Reconstruct it once more while the member is hidden: the session knows
//     that from the reconstruction too.
//
// @evidence contracts/testing.md#behavioral-verification Session.Accepts, Holds and ApplyAll run on loaded Programs, and the import's error is read from the compiler.
// @evidence contracts/testing.md#independent-expectations The authored disk says when the member can be found, and TypeScript's code for a missing module says what the Program resolved.
// @evidence contracts/testing.md#distinguishing-cases A hidden, a returned and an unaffected member, after a load and after a reconstruction.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a project in memory.
func TestSessionLoadsAgainForAMemberItsImportsMissed(t *testing.T) {
  t.Parallel()
  const cannotFindModule = 2307
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const text = "export const value: number = 1;\n"
  value, beside := write("src/value.ts", text), write("src/beside.ts", "export {};\n")
  reader := write("src/reader.ts", "import { value } from \"./value\";\nexport const read: number = value;\n")

  hidden := value
  overlay := NewOverlayFS(compilerFS(hidingDisk{memoryDisk(root), &hidden}))
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: overlay, LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  session := NewSessionFromProgram(root, overlay, program)
  defer session.Close()
  expect := func(step string, resolved, current bool) {
    t.Helper()
    if missing := containsCode(session.Program().Diagnostics(), cannotFindModule); missing == resolved {
      t.Errorf("%s: the import is resolved: %t, want %t", step, !missing, resolved)
    }
    if accepted := session.Accepts(value); accepted != current {
      t.Errorf("%s: an edit of the member is accepted: %t, want %t", step, accepted, current)
    }
    if member, same := session.Holds(value, text); !member || same != current {
      t.Errorf("%s: member %t, same %t, want %t", step, member, same, current)
    }
    if member, same := session.Holds(beside, "export {};\n"); !member || !same || !session.Accepts(beside) {
      t.Errorf("%s: the file beside it is affected: member %t, same %t", step, member, same)
    }
  }
  expect("hidden", false, true)
  hidden = ""
  expect("returned", false, false)

  // reconstruct edits the reader in a way that no update in place can follow.
  reconstruct := func(source string) {
    t.Helper()
    write("src/reader.ts", source)
    if _, loads := session.ApplyAll([]SessionEdit{{Path: reader, Content: source}}); loads != 1 {
      t.Fatalf("%d reconstructions, want 1", loads)
    }
  }
  reconstruct("import { value } from \"./value\";\nimport \"./beside\";\nexport const read: number = value;\n")
  expect("reconstructed", true, true)
  hidden = value
  reconstruct("import { value } from \"./value\";\nexport const read: number = value;\n")
  expect("hidden during a reconstruction", false, true)
  hidden = ""
  expect("returned after a reconstruction", false, false)
}
