package linthost

import (
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestProjectSourceChangesFollowPhysicalPaths verifies what a kept project
// result learns about its sources between two cycles.
//
// A folder link can move to another place with the same text. The rule read the
// old physical path, so its result cannot stand although no source changed.
//
//  1. Compare two source lists and their physical paths, row by row.
//  2. Require the replaced, entered and left files, or no comparison at all.
//
// @evidence contracts/testing.md#behavioral-verification The comparison decides over parsed source files.
// @evidence contracts/testing.md#independent-expectations Each row moves one file or one link by hand.
// @evidence contracts/testing.md#distinguishing-cases A moved link beside equal and beside changed sources, a replaced, an entered and a left file each differ from the unchanged list.
// @evidence contracts/testing.md#execution-ownership Sources exist in memory. A resident rule that keeps its results belongs to TestResidentProjectRulesKeepTheirResults.
func TestProjectSourceChangesFollowPhysicalPaths(t *testing.T) {
  parse := func(name string) *shimast.SourceFile {
    return parseTSFile(t, "/project/"+name, "export {};\n")
  }
  a, b, c, next := parse("a.ts"), parse("b.ts"), parse("c.ts"), parse("a.ts")
  name := func(file *shimast.SourceFile) string { return string(file.FileName()) }
  at := func(directory string) map[string]string {
    return map[string]string{name(b): directory + "/b.ts"}
  }
  source := func(file *shimast.SourceFile, physical string) []publicrule.ProjectSource {
    if physical == "" {
      physical = absoluteProjectPath("", name(file))
    }
    return []publicrule.ProjectSource{{FileName: name(file), PhysicalName: physical}}
  }
  for _, row := range []struct {
    name                      string
    before, after             []*shimast.SourceFile
    linkedBefore, linkedAfter map[string]string
    want                      publicrule.ProjectSourceChanges
    incomparable              bool
  }{
    {name: "nothing", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{a, b}, linkedBefore: at("/one"), linkedAfter: at("/one")},
    {name: "a moved link", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{a, b}, linkedBefore: at("/one"), linkedAfter: at("/two"), incomparable: true},
    {name: "a moved link beside an edit", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{next, b}, linkedBefore: at("/one"), linkedAfter: at("/two"), incomparable: true},
    {name: "a link that became a folder", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{next, b}, linkedBefore: at("/one"), incomparable: true},
    {name: "an edit", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{next, b}, linkedBefore: at("/one"), linkedAfter: at("/one"),
      want: publicrule.ProjectSourceChanges{Replaced: source(a, "")}},
    {name: "a new linked file", before: []*shimast.SourceFile{a}, after: []*shimast.SourceFile{a, b}, linkedAfter: at("/two"),
      want: publicrule.ProjectSourceChanges{Entered: source(b, "/two/b.ts")}},
    {name: "a linked file that left", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{a, c}, linkedBefore: at("/one"),
      want: publicrule.ProjectSourceChanges{Entered: source(c, ""), Left: source(b, "/one/b.ts")}},
  } {
    changes, comparable := sourceChanges(row.before, row.after, row.linkedBefore, row.linkedAfter)
    if comparable == row.incomparable {
      t.Errorf("%s: comparable = %t", row.name, comparable)
    }
    if comparable && !(equalProjectSources(changes.Replaced, row.want.Replaced) && equalProjectSources(changes.Entered, row.want.Entered) && equalProjectSources(changes.Left, row.want.Left)) {
      t.Errorf("%s: changes = %+v, want %+v", row.name, changes, row.want)
    }
  }
}

func equalProjectSources(left, right []publicrule.ProjectSource) bool {
  if len(left) != len(right) {
    return false
  }
  for i := range left {
    if left[i] != right[i] {
      return false
    }
  }
  return true
}
