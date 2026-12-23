package compiler_test

import (
  "fmt"
  "slices"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationStartsOverWhereOthersMovedItsInputs verifies the
// resident compile answers from the disk where something besides a source's text
// decides the Program and moved.
//
// Its state describes the Program it checked last. Whatever else that Program
// was made from would otherwise keep a result of the former disk.
//
//  1. Delete the project's build information, and let another tsc build an edit
//     first. Start from what tsc recorded on a disk that ignores letter case:
//     nothing is checked.
//  2. Edit and delete the output of a referenced project, which the Program reads.
//  3. Edit a config the project extends, and one that is a source of the Program
//     too, like a package.json. Turn `incremental` on and off.
//  4. Rename a file in letter case alone on a disk that ignores case, and edit a
//     JSX pragma: each moves more than the file's own text.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation meets a disk that moved without it; its answers and files are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk is the oracle for every compile.
// @evidence contracts/testing.md#distinguishing-cases Deleted, foreign and folded build information, a referenced output, extended and imported configs, options, a renamed file and a pragma differ in who holds what moved. An edited source is the case of TestResidentCompilationAnswersAsTscDoes.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationStartsOverWhereOthersMovedItsInputs(t *testing.T) {
  t.Run("build information", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true,"incremental":true`)
    project.compile("first", ResidentChange{})
    delete(project.disk.files, project.buildInformation())
    project.compile("deleted", ResidentChange{Complete: true})
    changed := project.edit("src/value.ts", 2)
    project.tsc(project.disk, project.options.Args)
    project.compile("built by another", ResidentChange{Complete: true, Paths: []string{changed}})
    project.compile("edited after it", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 0)}})
  })
  t.Run("folded names", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true,"incremental":true`)
    project.disk.folds = true
    project.tsc(project.disk, project.options.Args)
    if first := project.compile("first", ResidentChange{}); first.Checked != 0 {
      t.Errorf("checked %d files that tsc's build information covers", first.Checked)
    }
  })
  t.Run("reference", func(t *testing.T) {
    project := newResidentProject(t, nil)
    project.disk.write("/upstream/tsconfig.json", `{"compilerOptions":{"composite":true,"noLib":true,"types":[],"rootDir":"src","outDir":"dist"},"include":["src"]}`)
    project.disk.write("/upstream/src/index.ts", "export const up: number = 1;\n")
    declaration := "/upstream/dist/index.d.ts"
    project.disk.write(declaration, "export declare const up: number;\n")
    project.disk.write("/project/src/index.ts", "import { up } from \"../../upstream/src/index\";\nexport const down: number = up;\n")
    project.disk.write("/project/tsconfig.json", `{"compilerOptions":{"strict":true,"noLib":true,"types":[],"rootDir":"src","outDir":"dist"},"include":["src"],"references":[{"path":"../upstream"}]}`)
    project.compile("first", ResidentChange{})
    project.disk.write(declaration, "export declare const up: string;\n")
    broken := project.compile("another type", ResidentChange{Complete: true, Paths: []string{declaration}})
    if broken.Status == 0 {
      t.Errorf("the referenced type did not reach the project: %+v", broken)
    }
    // A referenced project that failed to build may have written nothing.
    delete(project.disk.files, declaration)
    project.compile("no output", ResidentChange{Complete: true, Paths: []string{declaration}})
  })
  t.Run("extended config", func(t *testing.T) {
    project := newResidentProject(t, nil)
    base := "/project/base.json"
    project.disk.write(base, `{"compilerOptions":{"strict":true,"noLib":true,"types":[],"rootDir":"src","outDir":"dist"}}`)
    project.disk.write("/project/tsconfig.json", `{"extends":"./base.json","include":["src"]}`)
    project.edit("src/value.ts", 0)
    project.compile("first", ResidentChange{})
    project.disk.write(base, `{"compilerOptions":{"strict":true,"noLib":true,"types":[],"rootDir":"src","outDir":"other","declaration":true}}`)
    if moved := project.compile("changed", ResidentChange{Complete: true, Paths: []string{base}}); !moved.Loaded {
      t.Errorf("the extended config was not read again: %+v", moved)
    }
  })
  t.Run("imported config", func(t *testing.T) {
    project := newResidentProject(t, nil)
    config := func(more string) string {
      const file = "/project/tsconfig.json"
      project.disk.write(file, fmt.Sprintf(`{"compilerOptions":{"noLib":true,"types":[],"module":"nodenext","resolveJsonModule":true,"rootDir":".","outDir":"dist"%s},"include":["src"]}`, more))
      return file
    }
    manifest := "/project/package.json"
    config("")
    project.disk.write(manifest, `{"name":"project","type":"commonjs"}`)
    project.disk.write("/project/src/index.ts", "import * as config from \"../tsconfig.json\";\nimport * as manifest from \"../package.json\";\n// Kept.\nexport const both = [config, manifest];\n")
    project.compile("first", ResidentChange{})
    if result := project.compile("config", ResidentChange{Complete: true, Paths: []string{config(`,"removeComments":true`)}}); !result.Loaded {
      t.Errorf("the config was taken as a source alone: %+v", result)
    }
    project.disk.write(manifest, `{"name":"project","type":"module"}`)
    if result := project.compile("manifest", ResidentChange{Complete: true, Paths: []string{manifest}}); !result.Loaded {
      t.Errorf("the manifest was taken as a source alone: %+v", result)
    }
  })
  t.Run("incremental later", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true`)
    project.compile("first", ResidentChange{})
    project.compile("turned on", ResidentChange{Complete: true, Paths: []string{project.configure(`"strict":true,"incremental":true`)}})
    project.compile("edited", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 2)}})
    project.compile("turned off", ResidentChange{Complete: true, Paths: []string{project.configure(`"strict":true`)}})
  })
  t.Run("letter case", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true,"incremental":true`)
    project.disk.folds = true
    project.compile("first", ResidentChange{})
    // tsc trusts the spelling its build information holds, although the disk has
    // another. The answer is that of a build without it.
    project.forgets = true
    text := project.disk.files["/project/src/value.ts"].text
    delete(project.disk.files, "/project/src/value.ts")
    project.disk.write("/project/src/Value.ts", text)
    renamed := project.compile("renamed", ResidentChange{Complete: true, Paths: []string{"/project/src/Value.ts"}})
    if !slices.Contains(renamed.ProgramFiles, "/project/src/Value.ts") {
      t.Errorf("the former spelling stayed: %v", renamed.ProgramFiles)
    }
  })
  t.Run("jsx runtime", func(t *testing.T) {
    project := newResidentProject(t, nil)
    project.configure(`"strict":true,"jsx":"react-jsx"`)
    for name, attribute := range map[string]string{"first": "number", "second": "string"} {
      project.disk.write("/project/node_modules/"+name+"/jsx-runtime.d.ts", "export declare const jsx: number;\nexport namespace JSX { interface Element {} interface IntrinsicElements { item: { size: "+attribute+" } } }\n")
    }
    view := "/project/src/view.tsx"
    for _, runtime := range []string{"first", "second"} {
      project.disk.write(view, "/** @jsxImportSource "+runtime+" */\nexport const view = <item size={1} />;\n")
      project.compile(runtime, ResidentChange{Complete: true, Paths: []string{view}})
    }
  })
}
