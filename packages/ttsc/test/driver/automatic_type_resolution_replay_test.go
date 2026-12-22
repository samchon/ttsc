package driver_test

import (
  "fmt"
  "maps"
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestAutomaticTypeResolutionReplay verifies that the types a config brings in
// are resolved again from the place the compiler resolved them from, and that a
// change of one invalidates every source.
//
// An entry of `types` is written in no source. The compiler gives it a made-up
// containing file beside the config, and keeps only a canonical key of it. A
// replay from another spelling of that directory fails on a case-sensitive disk
// and refuses every cached output; a replay that does not run accepts a stale
// one, since no source text changed.
//
//  1. Load a mixed-case project from another working directory with package,
//     scoped, relative, wildcard and missing types, directly and through a
//     generated config and a package link.
//  2. Require the containing file of each, a successful replay, and the source's
//     own context for a reference written in one.
//  3. Point one package at another file, then let the missing one appear.
//     Require every source to be refused each time. With the first text back,
//     require only the manifest to stay refused, which answered in two ways.
//  4. Require a new Program over the changed packages to be accepted.
//
// @evidence contracts/testing.md#behavioral-verification Real Programs give the resolution tasks, which are replayed one by one, and NewTransformGraph reports the refused sources on the disk as it is then.
// @evidence contracts/testing.md#independent-expectations The authored directory gives each containing file, the authored list its names, and one of them has no package. `resolution-changed` is the published reason.
// @evidence contracts/testing.md#distinguishing-cases Directives stand beside a reference in a source, a direct config beside a generated one, a folder beside a link, and a moved target beside an appearing one.
// @evidence contracts/testing.md#execution-ownership This Go unit loads each Program in process over a temporary project. On Windows it creates the link itself as a junction.
func TestAutomaticTypeResolutionReplay(t *testing.T) {
  for _, indirect := range []bool{false, true} {
    workspace := t.TempDir()
    root := filepath.Join(workspace, "OwnerProject")
    cwd := filepath.Join(workspace, "OtherWorkingDirectory")
    if err := os.MkdirAll(cwd, 0o755); err != nil {
      t.Fatal(err)
    }
    writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "esnext", "moduleResolution": "bundler",
    "types": ["*", "client-pkg", "client-pkg/client", "@scope/client-pkg/client", "./ambient/client", "missing-types"]
  },
  "files": ["index.ts", "nested/consumer.ts"]
}`)
    writeProjectFile(t, root, "index.ts", "export const value = true;\n")
    writeProjectFile(t, root, "nested/consumer.ts", "/// <reference types=\"client-pkg/client\" />\nexport const consumer = true;\n")
    writeProjectFile(t, root, "ambient/client.d.ts", "declare const relativeClient: string;\n")
    writeProjectFile(t, root, "node_modules/@types/primary/index.d.ts", "declare const primaryClient: string;\n")
    writeProjectFile(t, root, "node_modules/@scope/client-pkg/package.json", `{"name":"@scope/client-pkg","version":"1.0.0","exports":{"./client":"./client.d.ts"}}`)
    writeProjectFile(t, root, "node_modules/@scope/client-pkg/client.d.ts", "declare const scopedClient: string;\n")
    directory := "node_modules/client-pkg"
    if indirect {
      directory = "node_modules/.pnpm/client-pkg@1.0.0/node_modules/client-pkg"
    }
    const manifest = `{"name":"client-pkg","version":"1.0.0","exports":{".":"./index.d.ts","./client":"./client.d.ts"}}`
    writeProjectFile(t, root, directory+"/package.json", manifest)
    writeProjectFile(t, root, directory+"/index.d.ts", "declare const rootClient: string;\n")
    writeProjectFile(t, root, directory+"/client.d.ts", "declare const packageClient: string;\n")
    writeProjectFile(t, root, directory+"/moved.d.ts", "declare const movedClient: number;\n")

    config := filepath.Join(root, "tsconfig.json")
    options := driver.LoadProgramOptions{ForceNoEmit: true}
    if indirect {
      target, link := filepath.Join(root, filepath.FromSlash(directory)), filepath.Join(root, "node_modules", "client-pkg")
      if runtime.GOOS == "windows" {
        if err := windowsjunction.Create(link, target); err != nil {
          t.Fatal(err)
        }
      } else if err := os.Symlink(target, link); err != nil {
        t.Fatal(err)
      }
      wrapper := filepath.Join(workspace, "GeneratedConfig")
      writeProjectFile(t, wrapper, "tsconfig.json", fmt.Sprintf(`{"extends":%q,"compilerOptions":{"strict":true}}`, filepath.ToSlash(config)))
      options.SemanticConfigPath = config
      config = filepath.Join(wrapper, "tsconfig.json")
    }
    load := func() *driver.Program {
      t.Helper()
      // A resident filesystem cache would hide the changes below.
      options.FS = bundled.WrapFS(osvfs.FS())
      program, diagnostics, err := driver.LoadProgram(cwd, config, options)
      if err != nil || len(diagnostics) != 0 {
        t.Fatalf("indirect %v: load: %v %v", indirect, err, diagnostics)
      }
      t.Cleanup(func() { _ = program.Close() })
      return program
    }
    program := load()

    automatic := map[string]bool{}
    written := false
    for _, task := range shimcompiler.ProgramResolutionTasks(program.TSProgram) {
      if task.Universal {
        automatic[task.Name] = true
        if want := filepath.ToSlash(filepath.Join(root, "__inferred type names__.ts")); string(task.ContainingFile) != want {
          t.Errorf("indirect %v: %s is contained in %q, want %q", indirect, task.Name, task.ContainingFile, want)
        }
        if (task.ResolvedFile == "") != (task.Name == "missing-types") {
          t.Errorf("indirect %v: %s resolved to %q", indirect, task.Name, task.ResolvedFile)
        }
      } else if task.Kind == shimcompiler.ProgramResolutionKindTypeReference {
        written = true
        if want := filepath.ToSlash(filepath.Join(root, "nested", "consumer.ts")); string(task.ContainingFile) != want || string(task.SourceFile) != want {
          t.Errorf("indirect %v: the written reference lost its source: %+v", indirect, task)
        }
      }
      if !shimcompiler.ReplayProgramResolutions([]shimcompiler.ProgramResolutionTask{task}, program.FS) {
        t.Errorf("indirect %v: an unchanged resolution was refused: %+v", indirect, task)
      }
    }
    for _, name := range []string{"primary", "client-pkg", "client-pkg/client", "@scope/client-pkg/client", "./ambient/client", "missing-types"} {
      if !automatic[name] {
        t.Errorf("indirect %v: %s was not resolved", indirect, name)
      }
    }
    if !written {
      t.Errorf("indirect %v: the written reference was not resolved", indirect)
    }

    accepted := func(when string, program *driver.Program, want map[string]string) {
      t.Helper()
      if failures := driver.NewTransformGraph(program, root).InputProofFailures; !maps.Equal(failures, want) {
        t.Errorf("indirect %v: %s: refused %v, want %v", indirect, when, failures, want)
      }
    }
    refused := func(when string) {
      t.Helper()
      graph := driver.NewTransformGraph(program, root)
      for _, source := range []string{"index.ts", "nested/consumer.ts"} {
        if _, present := graph.Edges[source]; !present {
          t.Errorf("indirect %v: %s: the graph lacks %s", indirect, when, source)
        }
      }
      for source := range graph.Edges {
        if failure := graph.InputProofFailures[source]; failure != "resolution-changed" {
          t.Errorf("indirect %v: %s: %s failed with %q", indirect, when, source, failure)
        }
      }
    }
    accepted("unchanged", program, nil)
    if indirect {
      continue
    }
    writeProjectFile(t, root, directory+"/package.json", `{"name":"client-pkg","version":"1.0.0","exports":{".":"./index.d.ts","./client":"./moved.d.ts"}}`)
    refused("a moved target")
    writeProjectFile(t, root, directory+"/package.json", manifest)
    // This Program saw two texts of the manifest, so no proof of it holds again.
    accepted("a restored target", program, map[string]string{directory + "/package.json": "content-changed"})
    writeProjectFile(t, root, "node_modules/missing-types/package.json", `{"name":"missing-types","version":"1.0.0","types":"index.d.ts"}`)
    writeProjectFile(t, root, "node_modules/missing-types/index.d.ts", "declare const appeared: string;\n")
    refused("an appearing package")
    accepted("a new Program", load(), nil)
  }
}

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
