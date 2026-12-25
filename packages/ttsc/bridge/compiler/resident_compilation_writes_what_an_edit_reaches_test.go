package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationWritesWhatAnEditReaches verifies the JavaScript of a
// file follows a declaration it reaches only through other files, and an output
// that stays the same is not written for that (samchon/ttsc#2912).
//
// tsc --watch writes the JavaScript of the edited file and of its direct
// importers. A resident compile that trusted it left the old value in the others.
//
//  1. Compile a project where one file's JavaScript is made from a declaration
//     behind another file: an enum member from a constant, a const enum's member,
//     an import that stays only for a class, the metadata of a decorator, and a
//     global type.
//  2. Edit that declaration twice. A loaded file counts as moved at the first
//     comparison, so only the second edit shows what the state keeps.
//  3. Require the files of a new tsc process after each edit, and after the second
//     exactly the writes of the edited file, its direct importers and the file
//     whose JavaScript moved.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation writes to a disk that records every write; its answers and files are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine without build information is the oracle for the files, and the authored imports state which are written.
// @evidence contracts/testing.md#distinguishing-cases Five ways a declaration enters JavaScript, isolated modules and kept build information each miss a mark of their own; an importer whose JavaScript stays separates a mark from a write.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationWritesWhatAnEditReaches(t *testing.T) {
  constant := map[string]string{
    "barrel.ts": "export * from \"./source\";\n",
    "size.ts":   "import { limit } from \"./barrel\";\nexport enum Size { Max = limit }\n",
    // Its JavaScript names the constant and holds no value of it.
    "idle.ts": "import { limit } from \"./barrel\";\nexport const same: number = limit;\n",
  }
  limits := [3]string{"export const limit = 10;\n", "export const limit = 20;\n", "export const limit = 30;\n"}
  const decorated = "declare function mark(target: object, key: string): any;\n"
  for _, c := range []struct {
    name, options string
    // files stand beside source.ts, which holds one of texts after the other.
    files map[string]string
    texts [3]string
    // written are the outputs of the second edit.
    written []string
  }{
    {"enum member", ``, constant, limits, []string{"barrel.js", "size.js", "source.js"}},
    {"enum member with build information", `,"incremental":true`, constant, limits, []string{"barrel.js", "size.js", "source.js"}},
    // tsc marks no importer here, so the barrel is compared like the others.
    {"enum member of isolated modules", `,"isolatedModules":true`, constant, limits, []string{"size.js", "source.js"}},
    {"const enum", ``, map[string]string{
      "barrel.ts": "export * from \"./source\";\n",
      "levels.ts": "import { limit } from \"./barrel\";\nexport const enum Levels { Top = limit }\n",
      "use.ts":    "import { Levels } from \"./levels\";\nexport const top: number = Levels.Top;\n",
    }, limits, []string{"barrel.js", "source.js", "use.js"}},
    {"import of a class", ``, map[string]string{
      "barrel.ts": "export * from \"./source\";\n",
      "user.ts":   "import { Shape } from \"./barrel\";\nexport const made = new Shape();\n",
    }, [3]string{
      "export interface Shape { size: number }\n",
      "export class Shape { size: number = 1; }\n",
      "export interface Shape { size: number }\n",
    }, []string{"barrel.js", "source.js", "user.js"}},
    {"decorator metadata", `,"experimentalDecorators":true,"emitDecoratorMetadata":true`, map[string]string{
      "barrel.ts": "export * from \"./source\";\n",
      "marked.ts": "import { Key } from \"./barrel\";\n" + decorated + "export class Marked { @mark key: Key = null!; }\n",
    }, [3]string{"export type Key = string;\n", "export type Key = number;\n", "export type Key = string;\n"}, []string{"barrel.js", "marked.js", "source.js"}},
    // Nothing leads from the class to the file that declares the global type.
    {"global type", `,"experimentalDecorators":true,"emitDecoratorMetadata":true`, map[string]string{
      "shared.ts": "import { Key } from \"./source\";\ndeclare global { type Shared = Key }\n",
      "marked.ts": decorated + "export class Marked { @mark key: Shared = null!; }\n",
    }, [3]string{"export type Key = string;\n", "export type Key = number;\n", "export type Key = string;\n"}, []string{"marked.js", "shared.js", "source.js"}},
  } {
    t.Run(c.name, func(t *testing.T) {
      const source = "/project/src/source.ts"
      project := newResidentProject(t, nil)
      project.configure(`"strict":true,"declaration":false` + c.options)
      for name, text := range c.files {
        project.disk.write("/project/src/"+name, text)
      }
      project.disk.write(source, c.texts[0])
      project.compile("first", ResidentChange{})
      // tsc keeps the old value too when it starts from its build information.
      project.forgets = true
      for _, text := range c.texts[1:] {
        project.disk.write(source, text)
        project.compile(text, ResidentChange{Complete: true, Paths: []string{source}})
      }
      var written []string
      for _, act := range project.disk.asked {
        if name, output := strings.CutPrefix(act, "write /project/dist/"); output && !strings.HasSuffix(name, ".tsbuildinfo") {
          written = append(written, name)
        }
      }
      slices.Sort(written)
      if !slices.Equal(written, c.written) {
        t.Errorf("the second edit wrote %q, want %q", written, c.written)
      }
    })
  }
}
