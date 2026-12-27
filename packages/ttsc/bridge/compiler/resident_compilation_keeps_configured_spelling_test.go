package compiler_test

import (
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationKeepsConfiguredSpelling verifies that the first
// import of a root does not change its directory entry (#3083, #3486).
//
//  1. Import a root through a different spelling before the root is visited.
//  2. Check membership and save the unmodified root without reloading.
//  3. Rename the root to the import's spelling and require a reload.
//
// @evidence contracts/testing.md#behavioral-verification The resident host answers membership and compiles the reported change.
// @evidence contracts/testing.md#independent-expectations The authored directory listing supplies each spelling independently of import order.
// @evidence contracts/testing.md#distinguishing-cases A true rename and an alternate import have identical keys and contents.
// @evidence contracts/testing.md#execution-ownership A private memory disk supplies all names and its case policy.
func TestResidentCompilationKeepsConfiguredSpelling(t *testing.T) {
  const root = "/project/src/value.ts"
  const alias = "/project/src/Value.ts"
  project := newResidentProject(t, []string{"--noEmit"})
  project.disk.folds = true
  project.configure(`"forceConsistentCasingInFileNames":false`)
  project.disk.write("/project/src/reader.ts", "import './Value';\n")
  project.disk.write(root, "export const value = 1;\n")
  if first := project.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
    t.Fatalf("initial compile: %+v", first)
  }
  if member, same := project.host.Holds(root); !member || !same {
    t.Fatalf("refused the configured spelling: member=%v same=%v", member, same)
  }
  if saved := project.host.Compile(ResidentChange{Complete: true, Paths: []string{root}}); saved.Loaded || saved.Declined || saved.Status != 0 {
    t.Fatalf("ordinary save: %+v", saved)
  }
  project.disk.files[alias] = project.disk.files[root]
  delete(project.disk.files, root)
  for _, report := range []string{root, alias} {
    if member, same := project.host.Holds(report); !member || same {
      t.Errorf("rename reported as %s: member=%v same=%v", report, member, same)
    }
  }
  if renamed := project.host.Compile(ResidentChange{Complete: true, Paths: []string{alias}}); !renamed.Loaded || renamed.Declined || renamed.Status != 0 {
    t.Fatalf("renamed root: %+v", renamed)
  }
}
