package driver_test

import (
  "fmt"
  "path/filepath"
  "runtime"
  "strings"
  "sync"
  "sync/atomic"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverEmitSerializesEveryWriteCallback verifies that every whole-program
// emit hands its caller one output at a time, each once and with its own text.
//
// The compiler writes files from parallel workers, and a caller may keep plain
// state in its callback, as a rewriter's per-file cursors are. Repeating an
// emit until two workers happen to collide proves nothing when they do not.
// The first callback of each emit therefore yields many times, so any worker
// that a lock does not stop enters meanwhile and is seen.
//
//  1. Load eight sources that emit JavaScript and declarations.
//  2. Emit through every whole-program operation, holding the first callback.
//  3. Require that no callback overlapped another, that each output came once,
//     and that it holds its own source's name.
//  4. Require EmitAll's rewrite of each source in that source's output.
//
// @evidence contracts/testing.md#behavioral-verification EmitAllRaw, EmitAll, EmitIncremental and EmitWithPluginTransformers run over one Program; overlap, count, names and text of their callbacks are observed.
// @evidence contracts/testing.md#independent-expectations The authored source names determine the sixteen output names, the text each holds and each rewrite.
// @evidence contracts/testing.md#distinguishing-cases An unserialized operation enters a second callback while the first waits; a lost, repeated or misrouted output changes a count or a text; a rewrite routed to another source changes that output.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the compiler library in process over a temporary project and writes no output.
func TestDriverEmitSerializesEveryWriteCallback(t *testing.T) {
  root := t.TempDir()
  names := []string{"index", "alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta"}
  writeProjectFile(t, root, "tsconfig.json", fmt.Sprintf(`{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin",
    "declaration": true,
    "strict": true
  },
  "files": [%s]
}
`, `"`+strings.Join(filesList(names), `", "`)+`"`))
  for _, name := range names {
    writeProjectFile(t, root, name+".ts", fmt.Sprintf(
      "declare const plugin: { make(input: string): string };\nexport const %s = plugin.make(%q);\n", name, name))
  }
  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diags) != 0 {
    t.Fatalf("LoadProgram: diagnostics=%#v err=%v", diags, err)
  }
  defer prog.Close()
  rewrites := driver.NewRewriteSet()
  for _, name := range names {
    rewrites.Add(driver.Rewrite{
      File: prog.SourceFile(filepath.Join(root, name+".ts")), RootName: "plugin", Method: "make",
      Replacement: fmt.Sprintf("%q", "rewritten-"+name), ConsumeParens: true,
    })
  }

  for _, operation := range []struct {
    name string
    // value is what the JavaScript of a source assigns.
    value string
    emit  func(shimcompiler.WriteFile) ([]driver.Diagnostic, error)
  }{
    {"EmitAllRaw", `plugin.make("%s")`, func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      _, diagnostics, err := prog.EmitAllRaw(write)
      return diagnostics, err
    }},
    {"EmitAll", `"rewritten-%s"`, func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      _, diagnostics, err := prog.EmitAll(rewrites, write)
      return diagnostics, err
    }},
    {"EmitIncremental", `plugin.make("%s")`, func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      _, diagnostics, _, err := prog.EmitIncremental(nil, write)
      return diagnostics, err
    }},
    {"EmitWithPluginTransformers", `plugin.make("%s")`, func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      return prog.EmitWithPluginTransformers([]driver.PluginTransform{keptSource}, write)
    }},
  } {
    t.Run(operation.name, func(t *testing.T) {
      var active, overlaps atomic.Int32
      var mutex sync.Mutex
      outputs := map[string][]string{}
      // The plugin operation writes its JavaScript from one goroutine, so the
      // first callback of each kind waits.
      held := map[string]bool{}
      diagnostics, err := operation.emit(func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
        defer active.Add(-1)
        if active.Add(1) != 1 {
          overlaps.Add(1)
        }
        name, kind := filepath.Base(string(file)), filepath.Ext(string(file))
        mutex.Lock()
        first := !held[kind]
        held[kind] = true
        outputs[name] = append(outputs[name], text)
        mutex.Unlock()
        // Each yield runs the workers that could enter now.
        for yields := 0; first && yields < 10_000 && active.Load() == 1; yields++ {
          runtime.Gosched()
        }
        return nil
      })
      if err != nil || len(diagnostics) != 0 {
        t.Fatalf("diagnostics=%#v err=%v", diagnostics, err)
      }
      if overlaps.Load() != 0 {
        t.Fatalf("%d callbacks ran beside another", overlaps.Load())
      }
      if len(outputs) != 2*len(names) {
        t.Errorf("wrote %d outputs, want %d", len(outputs), 2*len(names))
      }
      for _, name := range names {
        for output, want := range map[string]string{
          name + ".js":   fmt.Sprintf("exports.%s = "+operation.value+";", name, name),
          name + ".d.ts": fmt.Sprintf("export declare const %s: string;", name),
        } {
          if texts := outputs[output]; len(texts) != 1 || !strings.Contains(texts[0], want) {
            t.Errorf("%s was written as %q, want once with %s", output, texts, want)
          }
        }
      }
    })
  }
}

// filesList appends the `.ts` extension to every entry in `names`, keeping the
// tsconfig `files` array in step with the fixture written to disk.
func filesList(names []string) []string {
  out := make([]string, len(names))
  for i, name := range names {
    out[i] = name + ".ts"
  }
  return out
}
