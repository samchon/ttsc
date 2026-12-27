package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationTracksSourceInputs verifies that a source suffix
// cannot hide a response file, inherited config or manifest (#3450).
//
//  1. Include a nested response file among the TypeScript roots.
//  2. Change null checking through that source and compare with fresh tsc.
//  3. Give another root the identity of a config or package manifest in
//     both link directions and check it beside an independent equal copy.
//
// @evidence contracts/testing.md#behavioral-verification Holds and Compile use real upstream command-line and project parsing.
// @evidence contracts/testing.md#independent-expectations Only strict null checking rejects the assignment. The authored links identify which equal files supply resolution.
// @evidence contracts/testing.md#distinguishing-cases Direct nested argument reads and both directions of a file link lack JSON source names. A copy stays editable.
// @evidence contracts/testing.md#execution-ownership This Go unit runs both compiler paths against in-memory files.
func TestResidentCompilationTracksSourceInputs(t *testing.T) {
  const args = "/project/src/args.ts"
  p := newResidentProject(t, []string{"--noEmit", "@/project/outer.args"})
  p.configure(`"strict":false,"declaration":false`)
  p.disk.write("/project/outer.args", "@"+args)
  p.disk.write(args, " ")
  p.disk.write("/project/src/library.d.ts", residentLibrary+"\ndeclare let strictNullChecks: number;\n")
  p.disk.write("/project/src/main.ts", "export const n: number = null;")
  if result := p.compile("initial", ResidentChange{}); result.Status != 0 || !slices.Contains(result.ProgramFiles, args) {
    t.Fatalf("response file missing from roots: %+v", result)
  }
  if member, same := p.host.Holds(args); member || same {
    t.Error("response source was admitted")
  }
  change := ResidentChange{Complete: true, Paths: []string{args}}
  p.disk.write(args, "--strictNullChecks")
  if result := p.compile("strict", change); !result.Loaded || !strings.Contains(result.Output, "TS2322") {
    t.Errorf("ignored the nested response: %+v", result)
  }
  p.disk.write(args, " ")
  if result := p.compile("loose", change); !result.Loaded || result.Status != 0 {
    t.Errorf("kept the old response: %+v", result)
  }
  const data = "/project/src/data.ts"
  const copyName = "/project/src/copy.ts"
  for _, input := range []string{"/project/base.json", "/project/package.json"} {
    for _, link := range []string{input, data} {
      project := newResidentProject(t, []string{"--noEmit"})
      project.disk.write("/project/tsconfig.json", `{"extends":"./base.json","compilerOptions":{"noLib":true,"module":"esnext","moduleResolution":"bundler","types":[]},"files":["src/library.d.ts","src/data.ts","src/copy.ts","src/main.ts"]}`)
      project.disk.write("/project/base.json", "{}")
      project.disk.write("/project/src/main.ts", "import '#missing';")
      target := data
      if link == data {
        target = input
      }
      project.disk.links = map[string]string{link: target}
      project.disk.write(target, "{}")
      project.disk.write(copyName, "{}")
      if result := project.host.Compile(ResidentChange{}); result.Declined || !slices.Contains(result.ProgramFiles, data) {
        t.Fatalf("missing source root: %+v", result)
      }
      if known, same := project.host.Holds(copyName); !known || !same {
        t.Error("independent source copy was refused")
      }
      if known, same := project.host.Holds(data); known || same {
        t.Errorf("accepted %s linked to %s", link, target)
      }
    }
  }
}
