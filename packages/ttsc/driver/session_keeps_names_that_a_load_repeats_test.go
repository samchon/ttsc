package driver

import (
  "slices"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// TestSessionKeepsNamesThatALoadRepeats verifies that a session follows a save
// of a source whose name never matched the disk (samchon/ttsc#3709).
//
// "files" and imports spell a source as they like. A session that took such a
// name for a rename would load the project again at every save and get the same
// name each time. The question for the stored names is asked at every save as
// well, so it may list a folder only once for all files of a request.
//
//  1. Load a project whose list and import spell two sources otherwise than the
//     disk, beside two sources of the disk's spelling.
//  2. Report all of them by their stored names, with a Realpath that repeats the
//     asked letter case and one that corrects it.
//  3. Require admission and membership to keep the Program, and each to list each
//     folder up to the project at most once.
//
// @evidence contracts/testing.md#behavioral-verification Session.Accepts, Membership and Holds answer over a loaded Program and the live disk.
// @evidence contracts/testing.md#independent-expectations The authored config and import repeat their spelling in every load, and the authored paths have two folders.
// @evidence contracts/testing.md#distinguishing-cases A listed name, an imported name and names equal to the disk stand side by side, under both kinds of Realpath. TestSessionFollowsPathSpelling has the renames.
// @evidence contracts/testing.md#execution-ownership A private memory project supplies the disk and records its listings.
func TestSessionKeepsNamesThatALoadRepeats(t *testing.T) {
  root := newMemoryProject(t)
  disk := memoryDisk(root)
  disk.folds = true
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/Listed.ts","src/reader.ts","src/beside.ts"]}`)
  const text = "export const value = 1;\n"
  paths := []string{
    write("src/listed.ts", text),
    write("src/reader.ts", "import \"./Imported\";\n"),
    write("src/beside.ts", text),
    write("src/imported.ts", text),
  }
  aliases := map[shimtspath.RootedPath]shimtspath.RootedPath{}
  listings := &listingDisk{aliasedDisk: aliasedDisk{disk, aliases}}
  overlay := NewOverlayFS(compilerFS(listings))
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: overlay, LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  session := NewSessionFromProgram(root, overlay, program)
  defer session.Close()
  for _, corrects := range []bool{false, true} {
    if corrects {
      for _, stored := range []string{"Listed.ts", "Imported.ts"} {
        aliases[shimtspath.RootedPath(root+"/src/"+stored)] = shimtspath.RootedPath(root + "/src/" + strings.ToLower(stored))
      }
    }
    for _, path := range paths {
      if !session.Accepts(path) {
        t.Errorf("corrects=%t: refused a save of %s", corrects, path)
      }
    }
    if member, same := session.Holds(paths[0], text); !member || !same {
      t.Errorf("corrects=%t: member=%t same=%t", corrects, member, same)
    }
    // Two of these names equal the disk, so nothing is read beyond the folders.
    equal := paths[1:3]
    for name, ask := range map[string]func() bool{
      "admission": func() bool { return session.Accepts(equal...) },
      "membership": func() bool {
        known, same := session.Membership(equal)
        return known && same
      },
    } {
      listings.folders = nil
      if !ask() {
        t.Errorf("corrects=%t: %s refused a save", corrects, name)
      }
      if want := []string{root + "/src", root}; !slices.Equal(listings.folders, want) {
        t.Errorf("corrects=%t: %s listed %q, want %q", corrects, name, listings.folders, want)
      }
    }
  }
}

// listingDisk records which folders are listed.
type listingDisk struct {
  aliasedDisk
  folders []string
}

func (d *listingDisk) GetAccessibleEntries(folder shimtspath.RootedDirectoryPath) vfs.Entries {
  d.mu.Lock()
  d.folders = append(d.folders, string(folder))
  d.mu.Unlock()
  return d.aliasedDisk.GetAccessibleEntries(folder)
}
