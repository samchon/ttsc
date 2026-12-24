package compiler_test

import (
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationTrustsAChangeAsFarAsItIsTold verifies what the
// resident compile concludes from the description of a change, and what it looks
// up although nobody told it.
//
// A complete change spares a comparison of every file. An incomplete one, or a
// text that moved after it was read, must not hide an edit.
//
//  1. Name an edited file as somebody else's input: the Program does not move,
//     unless the file is a manifest, and it does when nobody claims the file.
//  2. Leave an edit untold in an incomplete change: it is found. Ask for a load:
//     it happens.
//  3. Edit a file again right after a compile read it: that compile answers for the
//     text it read, and the next one for the later text.
//  4. Ask whether the disk has the text a file was parsed from, before and after
//     an edit, its restoration and an update (samchon/ttsc#2881).
//  5. Compile while a member is gone for the resolver alone, and bring it back: an
//     import that found nothing, or another file, tells the member apart from
//     what the Program read, until the next load (samchon/ttsc#2884).
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation receives each description; its loads, counts and answers are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk is the oracle, and the authored texts state which of them breaks the reader.
// @evidence contracts/testing.md#distinguishing-cases A claimed, an unknown and a manifest file, a complete and an incomplete change, and an edit before and after the read; imports and a type reference that missed a member, beside a package nobody has.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationTrustsAChangeAsFarAsItIsTold(t *testing.T) {
  t.Run("foreign input", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    // Nobody but the compiler can say what a manifest decides.
    note, manifest := "/project/note.txt", "/project/package.json"
    project.disk.write(note, "text\n")
    project.disk.write(manifest, `{"name":"project"}`)
    for _, c := range []struct {
      name, file string
      external   []string
      loaded     bool
    }{{"declared", note, []string{note}, false}, {"unknown", note, nil, true}, {"manifest", manifest, []string{manifest}, true}} {
      result := project.compile(c.name, ResidentChange{Complete: true, Paths: []string{c.file}, External: c.external})
      if result.Loaded != c.loaded || result.Parsed != 0 {
        t.Errorf("%s: loaded=%v parsed=%d", c.name, result.Loaded, result.Parsed)
      }
    }
  })
  t.Run("untold change", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    project.edit("src/value.ts", 2)
    project.compile("incomplete", ResidentChange{})
    if asked := project.compile("invalidated", ResidentChange{Complete: true, Invalidate: true}); !asked.Loaded {
      t.Errorf("the asked load did not happen: %+v", asked)
    }
  })
  t.Run("overtaken edit", func(t *testing.T) {
    for _, change := range []ResidentChange{{Complete: true, Paths: []string{"/project/src/value.ts"}}, {}} {
      project := openResidentProject(t, nil, `"strict":true`)
      project.compile("first", ResidentChange{})
      value := project.edit("src/value.ts", 1)
      project.disk.overtaken = map[string]string{value: residentSources["src/value.ts"][2]}
      // The next text breaks the reader, which the text told of does not.
      if result := project.host.Compile(change); change.Complete && result.Status != 0 {
        t.Errorf("the answer is not that of the text read first: %+v", result)
      }
      project.disk.overtaken = nil
      if told := project.compile("told", ResidentChange{Complete: true, Paths: []string{value}}); told.Status == 0 {
        t.Error("the later text did not reach the reader")
      }
    }
  })
  t.Run("held text", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true`)
    const value = "/project/src/value.ts"
    expect := func(name, path string, member, same bool) {
      t.Helper()
      if heldMember, heldSame := project.host.Holds(path); heldMember != member || heldSame != same {
        t.Errorf("%s: member=%v same=%v", name, heldMember, heldSame)
      }
    }
    expect("no Program", value, false, false)
    project.compile("first", ResidentChange{})
    expect("as read", value, true, true)
    expect("outside", "/project/src/absent.ts", false, false)
    expect("relative", "src/value.ts", false, false)
    project.edit("src/value.ts", 1)
    expect("edited", value, true, false)
    project.edit("src/value.ts", 0)
    expect("restored", value, true, true)
    project.edit("src/value.ts", 1)
    project.compile("told", ResidentChange{Complete: true, Paths: []string{value}})
    expect("updated", value, true, true)
    project.edit("src/value.ts", 0)
    expect("the text before the update", value, true, false)
  })
  t.Run("held imports", func(t *testing.T) {
    const value, ambient = "/project/src/value.ts", "/project/node_modules/@types/ambient/index.d.ts"
    for _, c := range []struct {
      name, missing, beside string
    }{
      {"nothing found", value, ""},
      {"a declaration found", value, "/project/src/value.d.ts"},
      {"a directory found", value, "/project/src/value/index.ts"},
      {"a type reference", ambient, ""},
    } {
      project := openResidentProject(t, nil, `"strict":true`)
      project.disk.write(ambient, "declare const ambient: 1;\n")
      project.disk.write("/project/src/reader.ts", "/// <reference types=\"ambient\" />\n/// <reference path=\"../node_modules/@types/ambient/index.d.ts\" />\nimport \"absent\";\nimport { value } from \"./value\";\nexport const read: number = value;\n")
      if c.beside != "" {
        project.disk.write(c.beside, "export declare const value: string;\n")
      }
      expect := func(step, path string, same bool) {
        t.Helper()
        if member, held := project.host.Holds(path); !member || held != same {
          t.Errorf("%s: %s: %s: member=%v same=%v", c.name, step, path, member, held)
        }
      }
      project.disk.missing = c.missing
      project.host.Compile(ResidentChange{})
      expect("still missing", c.missing, true)
      project.disk.missing = ""
      expect("found by now", c.missing, false)
      expect("found by now", "/project/src/other.ts", true)
      project.host.Compile(ResidentChange{Invalidate: true})
      expect("loaded again", c.missing, true)
    }
  })
}
