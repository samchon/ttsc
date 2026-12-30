package driver_test

import (
  "path/filepath"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestAutomaticTypeResolutionReplayWithoutConfig verifies that a Program made
// without a config resolves its automatic types from the working directory, in
// that directory's own spelling.
//
// An embedder may build a Program from options alone. There is no config beside
// which the compiler could place the made-up containing file.
//
//  1. Parse a project and drop the config's path from its options.
//  2. Create the Program from a mixed-case working directory.
//  3. Require one resolved task, its containing file, and a successful replay.
//
// @evidence contracts/testing.md#behavioral-verification CreateProgramFromConfig builds the Program, whose only task is read and replayed.
// @evidence contracts/testing.md#independent-expectations The authored directory and the single authored directive give the containing file and the count.
// @evidence contracts/testing.md#distinguishing-cases The case above holds the same directive with a config; a Program without any task is held by the ambient case.
// @evidence contracts/testing.md#execution-ownership This Go unit builds one Program in process over a temporary project.
func TestAutomaticTypeResolutionReplayWithoutConfig(t *testing.T) {
  directory := filepath.Join(t.TempDir(), "ConfiglessProject")
  writeProjectFile(t, directory, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"module":"esnext","moduleResolution":"bundler","types":["client-pkg/client"]},"files":["index.ts"]}`)
  writeProjectFile(t, directory, "index.ts", "export const value = true;\n")
  writeProjectFile(t, directory, "node_modules/client-pkg/package.json", `{"name":"client-pkg","version":"1.0.0","exports":{"./client":"./client.d.ts"}}`)
  writeProjectFile(t, directory, "node_modules/client-pkg/client.d.ts", "declare const client: string;\n")
  root := filepath.ToSlash(directory)
  filesystem := driver.DefaultFS()
  host := driver.DefaultHost(root, filesystem)
  parsed, diagnostics, err := driver.ParseTSConfig(filesystem, root, "tsconfig.json", host, nil)
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("parse: %v %v", err, diagnostics)
  }
  parsed.ParsedConfig.CompilerOptions.ConfigFilePath = ""
  program, diagnostics, err := driver.CreateProgramFromConfig(parsed, host)
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("create: %v %v", err, diagnostics)
  }
  tasks := shimcompiler.ProgramResolutionTasks(program)
  if len(tasks) != 1 || !tasks[0].Universal || tasks[0].ResolvedFile == "" {
    t.Fatalf("the Program resolved %+v", tasks)
  }
  if want := root + "/__inferred type names__.ts"; string(tasks[0].ContainingFile) != want {
    t.Errorf("the type is contained in %q, want %q", tasks[0].ContainingFile, want)
  }
  if !shimcompiler.ReplayProgramResolutions(tasks, filesystem) {
    t.Error("an unchanged resolution was refused")
  }
}
