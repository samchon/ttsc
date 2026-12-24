package driver_test

import (
  "path"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitPluginSkipsOutputsTheCompilerBlocks verifies that a plugin emit never
// writes an output the compiler refuses to write.
//
// Without an output directory, a JavaScript input is its own output. The plugin
// lane assembles the emit itself, so it must ask what the native emitter asks,
// or a build replaces the project's source with its transformed text
// (samchon/ttsc#2337).
//
//  1. Load a project without outDir whose files are a JavaScript input, two
//     inputs that share one output, and one ordinary input.
//  2. Emit through a transform that records the files it is given.
//  3. Assert that only the ordinary input was transformed and written, with its
//     source map.
//
// @evidence contracts/testing.md#behavioral-verification Runs the real plugin emit over a loaded Program and observes both its writes and its transform calls.
// @evidence contracts/testing.md#independent-expectations The authored file list and TypeScript's rules for overwritten inputs and shared outputs state the one output that may exist.
// @evidence contracts/testing.md#distinguishing-cases An overwritten input and a shared output stand beside an ordinary input that must still be written.
// @evidence contracts/testing.md#execution-ownership The Go driver unit owns a private temporary project, an in-memory writer and the Program it closes.
func TestEmitPluginSkipsOutputsTheCompilerBlocks(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"target":"es2020","module":"commonjs","lib":["es5"],"jsx":"react","allowJs":true,"sourceMap":true},"files":["main.js","shared.ts","shared.tsx","free.ts"]}`)
  for _, file := range []string{"main.js", "shared.ts", "shared.tsx", "free.ts"} {
    writeProjectFile(t, root, file, "export const value = 1;\n")
  }
  program, _, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || program == nil {
    t.Fatalf("load: %v", err)
  }
  defer program.Close()

  var transformed, written []string
  _, err = program.EmitWithPluginTransformer(func(_ *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile {
    transformed = append(transformed, path.Base(string(file.FileName())))
    return nil
  }, func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
    written = append(written, path.Base(string(name)))
    return nil
  })
  if err != nil {
    t.Fatalf("emit: %v", err)
  }
  if want := []string{"free.ts"}; !slices.Equal(transformed, want) {
    t.Errorf("transformed %v, want %v", transformed, want)
  }
  if want := []string{"free.js", "free.js.map"}; !slices.Equal(written, want) {
    t.Errorf("written %v, want %v", written, want)
  }
}
