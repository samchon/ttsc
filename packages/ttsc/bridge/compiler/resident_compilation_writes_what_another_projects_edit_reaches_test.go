package compiler_test

import (
  "fmt"
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationWritesWhatAnotherProjectsEditReaches verifies the
// JavaScript of a file follows a declaration that lies in another project of
// the workspace (samchon/ttsc#2912).
//
// A watch writes the outputs of its own project alone, so the edit counts only
// through the files that this project's Program takes from the other one.
//
//  1. Compile a project whose enum takes its value from a constant of another
//     project, behind that project's barrel. The Program holds the other sources
//     as its own, holds them behind a workspace link and writes none of them, or
//     holds the declarations that the referenced project wrote.
//  2. Edit the constant twice, where the Program reads it.
//  3. Require the files of a new tsc process after each edit, and after the second
//     exactly the writes that the edit reaches.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation writes to a disk that records every write; its answers and files are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk is the oracle for the files, and the authored imports state which are written.
// @evidence contracts/testing.md#distinguishing-cases Sources of the Program, sources of an external package and declaration files differ in what is written of the other project; the enum has to follow in each. Declarations of one project are the case of TestResidentCompilationWritesWhatAnEditReaches.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationWritesWhatAnotherProjectsEditReaches(t *testing.T) {
  const (
    script      = "export const limit = %d;\n"
    declaration = "export declare const limit = %d;\n"
  )
  for _, c := range []struct {
    name string
    // options follow those every case shares, and more follows the options.
    options, more string
    // barrel is what the enum imports.
    barrel string
    // edited holds the constant in the form of text.
    edited, text string
    written      []string
  }{
    {
      "sources of the Program", `"rootDir":".."`, ``, "../../upstream/src/barrel",
      "/upstream/src/source.ts", script,
      []string{"project/src/size.js", "upstream/src/barrel.js", "upstream/src/source.js"},
    },
    {
      "sources behind a workspace link", `"rootDir":"src"`, ``, "upstream",
      "/upstream/src/source.ts", script,
      []string{"size.js"},
    },
    {
      "declarations of a referenced project", `"rootDir":"src"`, `,"references":[{"path":"../upstream"}]`, "../../upstream/src/barrel",
      "/upstream/dist/source.d.ts", declaration,
      []string{"size.js"},
    },
  } {
    t.Run(c.name, func(t *testing.T) {
      project := newResidentProject(t, nil)
      project.disk.links = map[string]string{"/project/node_modules/upstream": "/upstream"}
      project.disk.write("/upstream/package.json", `{"name":"upstream","exports":"./src/barrel.ts"}`)
      project.disk.write("/upstream/tsconfig.json", `{"compilerOptions":{"composite":true,"noLib":true,"types":[],"rootDir":"src","outDir":"dist"},"include":["src"]}`)
      project.disk.write("/upstream/src/barrel.ts", "export * from \"./source\";\n")
      project.disk.write("/upstream/src/source.ts", fmt.Sprintf(script, 10))
      project.disk.write("/upstream/dist/barrel.d.ts", "export * from \"./source\";\n")
      project.disk.write("/upstream/dist/source.d.ts", fmt.Sprintf(declaration, 10))
      project.disk.write("/project/tsconfig.json", `{"compilerOptions":{"strict":true,"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","outDir":"dist",`+c.options+`},"include":["src"]`+c.more+`}`)
      project.disk.write("/project/src/size.ts", "import { limit } from \""+c.barrel+"\";\nexport enum Size { Max = limit }\n")
      if first := project.compile("first", ResidentChange{}); first.Status != 0 {
        t.Fatalf("the project does not compile: %+v", first)
      }
      for _, value := range []int{20, 30} {
        project.disk.write(c.edited, fmt.Sprintf(c.text, value))
        project.compile(fmt.Sprint(value), ResidentChange{Complete: true, Paths: []string{c.edited}})
      }
      var written []string
      for _, act := range project.disk.asked {
        if name, output := strings.CutPrefix(act, "write /project/dist/"); output {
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
