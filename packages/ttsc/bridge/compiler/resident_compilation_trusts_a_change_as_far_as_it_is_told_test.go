package compiler_test

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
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
//  5. Compile while the name that an import asks for is gone and the member is
//     not, and bring it back: the member is told apart from what the Program read,
//     whether its import found nothing or another file. A change that names it
//     with its old text loads, answers as tsc does and settles the question
//     (samchon/ttsc#2884). A change of two files asks once for a package that
//     nobody has.
//  6. Compile while a listed file is gone, and bring it back: the Program lacks
//     it, so the host does not answer for it until a change loads it.
//  7. Import a manifest and the config: the host does not answer for them, since
//     more than their text depends on them, but does for other JSON.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation receives each description; its loads, counts and answers are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk is the oracle, and the authored texts state which of them breaks the reader.
// @evidence contracts/testing.md#distinguishing-cases A claimed, an unknown and a manifest file, a complete and an incomplete change, and an edit before and after the read; a missed spelling, a missed directory, a missed file behind a package link and behind a type reference, and a missed link, with and without another file found instead, beside a package nobody has and a name that is still missing; a file gone for the whole load; a manifest and a config beside a data file.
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
    // The compiler asks for each root once, before it resolves an import. So only
    // another name of a member, or its directory, can be missed.
    const (
      value   = "/project/src/value.ts"
      nested  = "/project/src/nested/index.ts"
      ambient = "/project/packages/ambient/index.d.ts"
      linked  = "/project/packages/linked/main.d.ts"
    )
    for _, c := range []struct {
      name, member, missing, beside string
    }{
      {"another spelling", value, "/project/src/Value.ts", ""},
      {"a declaration found under another spelling", value, "/project/src/Value.ts", "/project/src/value.d.ts"},
      {"its directory gone", nested, "/project/src/nested", ""},
      {"a type reference behind a link", ambient, "/project/node_modules/@types/ambient/index.d.ts", ""},
      {"a file behind a link", linked, "/project/node_modules/linked/main.d.ts", ""},
      {"another file found behind a link", linked, "/project/node_modules/linked/main.d.ts", "/project/packages/linked/index.d.ts"},
      {"the target of a link gone", linked, "/project/node_modules/linked", ""},
    } {
      project := openResidentProject(t, nil, `"strict":true`)
      // The files are members whether or not an import finds them.
      project.disk.write("/project/tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist","strict":true},"include":["src"],"files":["src/value.ts","packages/ambient/index.d.ts","packages/linked/main.d.ts"]}`)
      project.disk.links = map[string]string{"/project/node_modules/@types/ambient": "/project/packages/ambient", "/project/node_modules/linked": "/project/packages/linked"}
      project.disk.write(ambient, "declare const ambient: 1;\n")
      project.disk.write("/project/packages/linked/package.json", `{"name":"linked","types":"./main.d.ts"}`)
      project.disk.write(linked, "export declare const value: number;\n")
      project.disk.write(nested, "export const value: number = 1;\n")
      spelled := "./value"
      if c.member == value {
        spelled, project.disk.folds = "./Value", true
      }
      project.disk.write("/project/src/reader.ts", "/// <reference types=\"ambient\" />\nimport \"absent\";\nimport { value } from \""+spelled+"\";\nimport { value as nested } from \"./nested\";\nimport { value as linked } from \"linked\";\nexport const read: number = value + nested + linked;\n")
      if c.beside != "" {
        project.disk.write(c.beside, "export declare const value: string;\n")
      }
      expect := func(step, path string, same bool) {
        t.Helper()
        if member, held := project.host.Holds(path); !member || held != same {
          t.Errorf("%s: %s: %s: member=%v same=%v", c.name, step, path, member, held)
        }
      }
      told := ResidentChange{Complete: true, Paths: []string{c.member}}
      project.disk.missing = c.missing
      project.host.Compile(ResidentChange{})
      expect("still missing", c.member, true)
      if result := project.host.Compile(told); result.Loaded {
        t.Errorf("%s: a file that no lookup finds yet asked for a load", c.name)
      }
      project.disk.missing = ""
      expect("found by now", c.member, false)
      expect("found by now", "/project/src/other.ts", true)
      // The text is the one the Program holds, and only a load resolves again.
      if result := project.compile(c.name, told); !result.Loaded {
        t.Errorf("%s: a file that a lookup finds by now asked for no load", c.name)
      }
      expect("loaded again", c.member, true)
      told.Paths = append(told.Paths, "/project/src/other.ts")
      if result := project.compile(c.name+", told again", told); result.Loaded {
        t.Errorf("%s: a found file asked for another load", c.name)
      }
      questions := 0
      for _, asked := range project.disk.asked {
        if asked == "list /project/node_modules/absent" {
          questions++
        }
      }
      if questions != 1 {
        t.Errorf("%s: two changed files asked %d times for the package nobody has", c.name, questions)
      }
    }
  })
  t.Run("gone root", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true`)
    const value = "/project/src/value.ts"
    expect := func(step string, held bool) {
      t.Helper()
      if member, same := project.host.Holds(value); member != held || same != held {
        t.Errorf("%s: member=%v same=%v, want %v", step, member, same, held)
      }
    }
    project.disk.missing = value
    project.host.Compile(ResidentChange{})
    expect("gone", false)
    project.disk.missing = ""
    expect("back", false)
    if result := project.compile("told", ResidentChange{Complete: true, Paths: []string{value}}); !result.Loaded {
      t.Error("a file that the Program lacks asked for no load")
    }
    expect("loaded", true)
  })
  t.Run("held configuration", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true,"resolveJsonModule":true`)
    const manifest = "/project/package.json"
    project.disk.write(manifest, `{"name":"project"}`)
    project.disk.write("/project/src/data.json", `{"value":1}`)
    project.disk.write("/project/src/reader.ts", "import manifest from \"../package.json\";\nimport config from \"../tsconfig.json\";\nimport data from \"./data.json\";\nexport const read = [manifest, config, data];\n")
    project.host.Compile(ResidentChange{})
    for path, answers := range map[string]bool{manifest: false, "/project/tsconfig.json": false, "/project/src/data.json": true} {
      if project.program().GetSourceFile(tspath.RootedFilePathFromAbsolute(path)) == nil {
        t.Errorf("%s is no member of the Program", path)
      }
      if member, same := project.host.Holds(path); member != answers || same != answers {
        t.Errorf("%s: member=%v same=%v", path, member, same)
      }
    }
  })
}
