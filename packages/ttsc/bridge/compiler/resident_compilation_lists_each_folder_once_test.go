package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationListsEachFolderOnce verifies what the question for the
// stored names costs. It is asked at every save, so its listings have to end at
// the project and be shared by the reported files.
//
//  1. Load four sources in three folders of one project, and a fifth in a folder
//     of its own.
//  2. Report the four, one under two spellings, to both questions of the host.
//  3. Require one listing per folder up to the project where the disk ignores the
//     letter case, none for the folder of the fifth source, and none at all where
//     the case counts.
//
// @evidence contracts/testing.md#behavioral-verification The recorded disk questions are those of Membership and Compile.
// @evidence contracts/testing.md#independent-expectations The authored paths of the reported files have three folders below the project and no other.
// @evidence contracts/testing.md#distinguishing-cases Two files share a folder and all share their parents. One folder holds a source that nobody reports. The case policy decides whether there is a question at all.
// @evidence contracts/testing.md#execution-ownership A private memory disk records every question. No process starts.
func TestResidentCompilationListsEachFolderOnce(t *testing.T) {
  paths := []string{"/project/src/a.ts", "/project/src/one/b.ts", "/project/src/one/c.ts", "/project/src/two/d.ts"}
  for _, folds := range []bool{true, false} {
    project := newResidentProject(t, []string{"--noEmit"})
    project.disk.folds = folds
    project.configure(`"strict":true`)
    for _, file := range paths {
      project.disk.write(file, "export {};\n")
    }
    project.disk.write("/project/src/unsaved/e.ts", "export {};\n")
    if first := project.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
      t.Fatalf("initial compile: %+v", first)
    }
    reported, want := slices.Clone(paths), []string(nil)
    if folds {
      reported = append(reported, "/project/src/A.ts")
      want = []string{"list /project", "list /project/src", "list /project/src/one", "list /project/src/two"}
    }
    listings := func() []string {
      listed := slices.DeleteFunc(slices.Clone(project.disk.asked), func(act string) bool { return !strings.HasPrefix(act, "list ") })
      slices.Sort(listed)
      return listed
    }
    project.disk.asked = nil
    if known, same := project.host.Membership(reported); !known || !same {
      t.Errorf("folds=%t: membership known=%t same=%t", folds, known, same)
    }
    if listed := listings(); !slices.Equal(listed, want) {
      t.Errorf("folds=%t: membership listed %q, want %q", folds, listed, want)
    }
    project.disk.asked = nil
    if result := project.host.Compile(ResidentChange{Complete: true, Paths: reported}); result.Loaded || result.Declined || result.Status != 0 {
      t.Errorf("folds=%t: saved sources: %+v", folds, result)
    }
    if listed := listings(); !slices.Equal(listed, want) {
      t.Errorf("folds=%t: the compile listed %q, want %q", folds, listed, want)
    }
  }
}
