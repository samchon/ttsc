package compiler_test

import (
  "path"
  "slices"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationFollowsPathSpelling verifies that a case-only rename
// reaches both membership queries and the next compile (samchon/ttsc#3083).
//
//  1. Load one source in a directory on a disk that ignores case.
//  2. Change only the spelling of the directory or file. Report either name.
//  3. Require the new spelling in the file list and reuse on the next save.
//
// @evidence contracts/testing.md#behavioral-verification The host answers membership before and after it compiles the reported change.
// @evidence contracts/testing.md#independent-expectations The new spelling is the only one in the supplied directory listing.
// @evidence contracts/testing.md#distinguishing-cases Old and new reports name identical text under the same compiler key. One rename leaves the basename alone.
// @evidence contracts/testing.md#execution-ownership The test supplies both the disk and its case policy without native file operations.
func TestResidentCompilationFollowsPathSpelling(t *testing.T) {
  const original = "/project/src/group/item.ts"
  for _, renamed := range []string{"/project/src/Group/item.ts", "/project/src/group/Item.ts"} {
    for _, reported := range []string{original, renamed} {
      project := newResidentProject(t, []string{"--noEmit"})
      project.disk.folds = true
      project.configure(`"strict":true`)
      project.disk.write(original, "export const item = 1;\n")
      if first := project.host.Compile(ResidentChange{}); first.Status != 0 || !slices.Contains(first.ProgramFiles, original) {
        t.Fatalf("initial compile: %+v", first)
      }
      project.disk.files[renamed] = project.disk.files[original]
      delete(project.disk.files, original)
      if member, same := project.host.Holds(reported); !member || same {
        t.Errorf("rename to %s reported as %s: member=%v same=%v", renamed, reported, member, same)
      }
      result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{reported}})
      if result.Status != 0 || !result.Loaded || !slices.Contains(result.ProgramFiles, renamed) || slices.Contains(result.ProgramFiles, original) {
        t.Errorf("missing new spelling %s after %s: %+v", renamed, reported, result)
      }
      if member, same := project.host.Holds(renamed); !member || !same {
        t.Errorf("after rename to %s: member=%v same=%v", renamed, member, same)
      }
      project.disk.asked = nil
      again := project.host.Compile(ResidentChange{Complete: true, Paths: []string{renamed, renamed}})
      if again.Declined || again.Loaded || again.Status != 0 || again.Parsed != 0 || again.Checked != 0 {
        t.Errorf("repeated save at %s: %+v", renamed, again)
      }
      group := path.Dir(renamed)
      if !slices.Equal(project.disk.asked, []string{"list " + group, "list /project/src", "list /project", "read " + renamed}) {
        t.Errorf("disk work for a duplicate notification: %v", project.disk.asked)
      }
    }
  }
}
