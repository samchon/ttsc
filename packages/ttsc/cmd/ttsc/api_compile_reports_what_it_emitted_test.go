package main

import (
  "encoding/json"
  "maps"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestAPICompileReportsWhatItEmitted verifies the members of a compile result
// that let the launcher keep outputs from one compile to the next.
//
// The launcher carries an output over when the result names its source among the
// Program's files, removes it when it does not, and repeats a whole result while
// its observations hold. A missing member turns that off silently, and a missing
// diagnostic passes a broken project.
//
//  1. Compile two sources with build information, store that information, edit
//     one source and compile again.
//  2. Compile a type error with build information, a declaration error without
//     it, and a project that names a state file but is not incremental.
//  3. Require the exact outputs, emitted sources, Program files, checked count
//     and diagnostic codes of each.
//
// @evidence contracts/testing.md#behavioral-verification The actual command loads, checks and emits each project into its JSON result, which is decoded.
// @evidence contracts/testing.md#independent-expectations The outputs follow the two authored sources, and the codes are the compiler's own for the authored errors.
// @evidence contracts/testing.md#distinguishing-cases An edited body re-emits one file while the Program still names both. The compiler's embedded library is no Program file. A state file alone selects the ordinary emit, whose result names no Program files.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one temporary project. No output is written to it except the state this test stores.
func TestAPICompileReportsWhatItEmitted(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, "")
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  const options = `"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"module":"commonjs","target":"es2020","outDir":"dist","tsBuildInfoFile":"dist/state.tsbuildinfo"`
  const leaf, edited = "export function leaf(): number { return 1; }\n", "export function leaf(): number { return 2; }\n"
  const broken = "export const leaf: number = \"text\";\n"
  const unnamed = "export const leaf = class { private hidden = 1; };\n"
  const stateFile = "dist/state.tsbuildinfo"
  state := ""
  for _, c := range []struct {
    name        string
    options     string
    leaf        string
    status      int
    outputs     []string
    emitted     []string
    incremental bool
    codes       []int32
  }{
    {"first incremental emit", `,"incremental":true`, leaf, 0, []string{"dist/leaf.js", "dist/main.js", stateFile}, []string{"leaf", "main"}, true, nil},
    {"edited body", `,"incremental":true`, edited, 0, []string{"dist/leaf.js", stateFile}, []string{"leaf"}, true, nil},
    {"incremental type error", `,"incremental":true`, broken, 2, nil, nil, true, []int32{2322}},
    {"declaration error", `,"declaration":true`, unnamed, 2, nil, nil, false, []int32{4094}},
    {"state file alone", ``, leaf, 0, []string{"dist/leaf.js", "dist/main.js"}, []string{"leaf", "main"}, false, nil},
  } {
    writeCommandProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{`+options+c.options+`},"files":["main.ts","leaf.ts"]}`)
    writeCommandProjectFile(t, root, "main.ts", "export const main = 1;\n")
    writeCommandProjectFile(t, root, "leaf.ts", c.leaf)
    if state != "" {
      writeCommandProjectFile(t, root, stateFile, state)
    }
    status, out, report := captureCommand(t, func(cmd command) int {
      return cmd.runAPICompile([]string{"--cwd", root, "--incremental-emit"})
    })
    var result apiCompileResult
    if err := json.Unmarshal([]byte(out), &result); err != nil {
      t.Fatalf("%s: status %d, %v, %q", c.name, status, err, report)
    }
    if status != c.status || report != "" {
      t.Errorf("%s: status %d, %q, want %d", c.name, status, report, c.status)
    }
    var codes []int32
    for _, diagnostic := range result.Diagnostics {
      codes = append(codes, diagnostic.Code)
    }
    if !slices.Equal(codes, c.codes) {
      t.Errorf("%s: diagnostics %+v, want the codes %v", c.name, result.Diagnostics, c.codes)
    }
    if c.codes == nil {
      if outputs := slices.Sorted(maps.Keys(result.Output)); !slices.Equal(outputs, c.outputs) {
        t.Errorf("%s: outputs %q, want %q", c.name, outputs, c.outputs)
      }
      emitted := map[string][]string{}
      for _, name := range c.emitted {
        emitted[filepath.Join(root, "dist", name+".js")] = []string{filepath.Join(root, name+".ts")}
      }
      if !maps.EqualFunc(result.EmittedSources, emitted, slices.Equal) {
        t.Errorf("%s: emitted sources %q, want %q", c.name, result.EmittedSources, emitted)
      }
    }
    var program []string
    if c.incremental {
      program = []string{filepath.ToSlash(filepath.Join(root, "leaf.ts")), filepath.ToSlash(filepath.Join(root, "main.ts"))}
    }
    slices.Sort(result.ProgramFiles)
    if !slices.Equal(result.ProgramFiles, program) {
      t.Errorf("%s: Program files %q, want %q", c.name, result.ProgramFiles, program)
    }
    if (result.CheckedFiles != nil) != c.incremental {
      t.Errorf("%s: a checked count was reported: %t", c.name, result.CheckedFiles != nil)
    } else if c.leaf == edited && *result.CheckedFiles != 1 {
      t.Errorf("%s: %d files were checked for one edited body", c.name, *result.CheckedFiles)
    }
    source := result.Observations[filepath.Join(root, "leaf.ts")]
    if !result.ObservationsComplete || source.ReadFile == nil {
      t.Errorf("%s: complete=%t, the edited source was observed as %+v", c.name, result.ObservationsComplete, source)
    }
    if text, stored := result.Output[stateFile]; stored {
      state = text
    }
  }
}
