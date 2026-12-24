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
//  5. Compile while a member is gone for the resolver alone, and bring it back:
//     the member is told apart from what the Program read, whether its import
//     found nothing or another file. A change that names it with its old text
//     loads, answers as tsc does and settles the question (samchon/ttsc#2884).
//  6. Import a manifest and the config: the host does not answer for them, since
//     more than their text depends on them, but does for other JSON.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation receives each description; its loads, counts and answers are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk is the oracle, and the authored texts state which of them breaks the reader.
// @evidence contracts/testing.md#distinguishing-cases A claimed, an unknown and a manifest file, a complete and an incomplete change, and an edit before and after the read; a missed file, a missed directory, a file of another name found instead and a package link, beside a package nobody has and a file that is still missing; a manifest and a config beside a data file.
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
    const (
      value    = "/project/src/value.ts"
      nested   = "/project/src/nested/index.ts"
      ambient  = "/project/node_modules/@types/ambient/index.d.ts"
      packed   = "/project/node_modules/packed/main.d.ts"
      linked   = "/project/packages/linked/main.d.ts"
      declares = "export declare const value: string;\n"
    )
    for _, c := range []struct {
      name, member, missing, beside string
    }{
      {"nothing found", value, value, ""},
      {"a declaration found", value, value, "/project/src/value.d.ts"},
      {"a directory found", value, value, "/project/src/value/index.ts"},
      {"its directory gone", nested, "/project/src/nested", ""},
      {"a type reference", ambient, ambient, ""},
      {"a file of another name found", packed, packed, "/project/node_modules/packed/index.d.ts"},
      {"a file behind a link", linked, linked, ""},
      {"another file found behind a link", linked, linked, "/project/packages/linked/index.d.ts"},
      {"the target of a link gone", linked, "/project/packages/linked", ""},
    } {
      project := openResidentProject(t, nil, `"strict":true`)
      // The files are members whether or not an import finds them.
      project.disk.write("/project/tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist","strict":true},"include":["src"],"files":["node_modules/@types/ambient/index.d.ts","node_modules/packed/main.d.ts","packages/linked/main.d.ts"]}`)
      project.disk.links = map[string]string{"/project/node_modules/linked": "/project/packages/linked"}
      project.disk.write(ambient, "declare const ambient: 1;\n")
      project.disk.write("/project/node_modules/packed/package.json", `{"name":"packed","types":"./main.d.ts"}`)
      project.disk.write("/project/packages/linked/package.json", `{"name":"linked","types":"./main.d.ts"}`)
      for _, file := range []string{packed, linked} {
        project.disk.write(file, "export declare const value: number;\n")
      }
      project.disk.write(nested, "export const value: number = 1;\n")
      project.disk.write("/project/src/reader.ts", "/// <reference types=\"ambient\" />\nimport \"absent\";\nimport { value } from \"./value\";\nimport { value as nested } from \"./nested\";\nimport { value as packed } from \"packed\";\nimport { value as linked } from \"linked\";\nexport const read: number = value + nested + packed + linked;\n")
      if c.beside != "" {
        project.disk.write(c.beside, declares)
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
      if result := project.compile(c.name+", told again", told); result.Loaded {
        t.Errorf("%s: a found file asked for another load", c.name)
      }
    }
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
