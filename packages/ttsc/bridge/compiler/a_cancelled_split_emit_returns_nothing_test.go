package compiler_test

import (
  "context"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestACancelledSplitEmitReturnsNothing verifies how an emit in two passes ends
// when its caller gives up, and where it writes when nobody gives it a writer.
//
// The declarations are out before the scripts begin. An answer that counted
// them alone would tell a caller that the scripts are written too.
//
//  1. Emit a value under noEmitOnError without a writer, and require the files
//     on the disk of the host and in the answer.
//  2. Cancel while the declaration goes out, and require no answer and no script.
//  3. Cancel while the script goes out, and require no answer.
//
// @evidence contracts/testing.md#behavioral-verification EmitWithDeclarationImports runs both passes of the upstream writer, and its answer and the disk are read.
// @evidence contracts/testing.md#independent-expectations The one source has one declaration and one script, in the documented order of the passes.
// @evidence contracts/testing.md#distinguishing-cases Each pass is cancelled once, beside an emit that nobody cancels.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestACancelledSplitEmitReturnsNothing(t *testing.T) {
  const declaration, script = "/project/dist/value.d.ts", "/project/dist/value.js"
  for _, row := range []struct {
    name, cancels string
    written       []string
    answered      bool
  }{
    {name: "finished", written: []string{declaration, script}, answered: true},
    {name: "declarations", cancels: declaration, written: []string{declaration}},
    {name: "scripts", cancels: script, written: []string{declaration, script}},
  } {
    p := newResidentProject(t, nil)
    p.configure(`"incremental":true,"noEmitOnError":true,"tsBuildInfoFile":"build.tsbuildinfo"`)
    p.edit("src/value.ts", 0)
    if first := p.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
      t.Fatalf("%s: initial compile: %+v", row.name, first)
    }
    delete(p.disk.files, declaration)
    delete(p.disk.files, script)
    ctx, cancel := context.WithCancel(context.Background())
    defer cancel()
    options := EmitOptions{EmitOnly: EmitAll}
    if row.cancels != "" {
      options.WriteFile = func(name tspath.RootedFilePath, text string, _ *WriteFileData) error {
        if string(name) == row.cancels {
          cancel()
        }
        return p.disk.WriteFile(name, text)
      }
    }
    parsed := func() func() { return func() {} }
    var state ResidentDiagnostics
    result, _, _ := state.EmitWithDeclarationImports(ctx, p.program(), p.program(), options, false, parsed, parsed)
    if (result != nil) != row.answered {
      t.Errorf("%s: answered %v, want %v", row.name, result != nil, row.answered)
    }
    var written []string
    for name := range p.disk.files {
      if strings.HasPrefix(name, "/project/dist/value") {
        written = append(written, name)
      }
    }
    slices.Sort(written)
    if !slices.Equal(written, row.written) {
      t.Errorf("%s: wrote %v, want %v", row.name, written, row.written)
    }
    if row.answered && !slices.Contains(result.EmittedFiles, tspath.RootedFilePath(script)) {
      t.Errorf("%s: the answer names %v", row.name, result.EmittedFiles)
    }
  }
}
