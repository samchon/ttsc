package driver

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestSessionFollowsPathSpelling verifies that a case-only rename changes a
// resident member even when its bytes and compiler key stay equal (#3486).
//
//  1. Load a member on a disk that folds case and check an ordinary save.
//  2. Rename its parent or its leaf and report either spelling.
//  3. Require admission and membership to agree that a reload is needed, whether
//     Realpath corrects the letter case, as on Windows, or repeats it, as on
//     macOS (samchon/ttsc#3709).
//
// @evidence contracts/testing.md#behavioral-verification Session queries run on a loaded Program against the live disk.
// @evidence contracts/testing.md#independent-expectations The authored rename changes the name in the directory listing and keeps the source text.
// @evidence contracts/testing.md#distinguishing-cases Either report has to reveal the rename, and neither may depend on Realpath, which gives the new name only in one half of the cases.
// @evidence contracts/testing.md#execution-ownership A private memory project supplies the case policy and closes each session.
func TestSessionFollowsPathSpelling(t *testing.T) {
  for _, name := range []string{"src/Group/item.ts", "src/group/Item.ts"} {
    t.Run(name, func(t *testing.T) {
      root := newMemoryProject(t)
      disk := memoryDisk(root)
      disk.folds = true
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", memoryConfig)
      const contents = "export const item = 1;"
      original := write("src/group/item.ts", contents)
      aliases := map[shimtspath.RootedPath]shimtspath.RootedPath{}
      overlay := NewOverlayFS(compilerFS(aliasedDisk{disk, aliases}))
      program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: overlay, LinkedPlugins: &[]PluginEntry{}})
      if err != nil || program == nil || len(diagnostics) != 0 {
        t.Fatalf("load: %v %v", diagnostics, err)
      }
      session := NewSessionFromProgram(root, overlay, program)
      defer session.Close()
      if known, same := session.Membership([]string{original}); !known || !same || !session.Accepts(original) {
        t.Fatal("ordinary save was refused")
      }
      disk.remove(original)
      renamed := write(name, contents)
      for index, report := range []string{renamed, original, renamed, original} {
        if index == 2 {
          aliases[shimtspath.RootedPath(original)] = shimtspath.RootedPath(renamed)
        }
        if session.Accepts(report) {
          t.Errorf("session accepted a renamed member under %s, corrected=%t", report, index >= 2)
        }
        if known, same := session.Membership([]string{report}); !known || same {
          t.Errorf("rename reported as %s, corrected=%t: known=%v same=%v", report, index >= 2, known, same)
        }
      }
    })
  }
}
