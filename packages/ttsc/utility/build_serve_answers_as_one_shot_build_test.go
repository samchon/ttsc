package utility

import (
  "bytes"
  "encoding/json"
  "io/fs"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// buildServeMutationProbe changes trees in place as the paths and strip plugins
// do: it rewrites "@/" specifiers and removes calls of trace.
type buildServeMutationProbe struct{}

func (buildServeMutationProbe) ApplyProgram(program *driver.Program, _ driver.PluginContext) error {
  for _, file := range program.SourceFiles() {
    file.Statements.Nodes = slices.DeleteFunc(file.Statements.Nodes, func(node *shimast.Node) bool {
      if node.Kind != shimast.KindExpressionStatement {
        return false
      }
      call := node.AsExpressionStatement().Expression
      callee := call
      if call.Kind == shimast.KindCallExpression {
        callee = call.AsCallExpression().Expression
      }
      return callee.Kind == shimast.KindIdentifier && callee.Text() == "trace"
    })
    var visit func(node *shimast.Node) bool
    visit = func(node *shimast.Node) bool {
      if node.Kind == shimast.KindStringLiteral && strings.HasPrefix(node.Text(), "@/") {
        node.AsStringLiteral().Text = "./" + node.Text()[2:]
        node.Flags |= shimast.NodeFlagsSynthesized
        node.Loc = shimcore.UndefinedTextRange()
      }
      node.ForEachChild(visit)
      return false
    }
    file.ForEachChild(visit)
  }
  return nil
}

// buildServeProjectionProbe also states that its effect is a source projection.
type buildServeProjectionProbe struct{ buildServeMutationProbe }

func (buildServeProjectionProbe) CheckProgram(*driver.Program, driver.PluginContext) error {
  return nil
}

func (buildServeProjectionProbe) SourceTransform(driver.PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  panic("a build must apply the plugin")
}

// TestBuildServeAnswersAsOneShotBuild verifies that a resident build writes and
// reports what a one-shot build does, whatever its linked plugins do to trees.
//
// A one-shot build checks the Program before its plugins change it. A specifier
// rewritten before its import is resolved names no module, and the declared
// types that come through it become any, so a resident host must resolve in the
// same order without checking every file again (samchon/ttsc#2312). A rewritten
// specifier of a re-export must not turn into an error that noEmitOnError
// answers by writing nothing (samchon/ttsc#2457). A declaration names a type
// that its file does not import by the nearest module that exports it, unless
// an import of the file already leads to it. A resident host that asked for
// declarations before the rewrite chose by an import the one-shot build no
// longer had (samchon/ttsc#2911).
//
//  1. Link a plugin that rewrites aliases and removes calls: as a projection with
//     and without declarations, as an unknown mutation, as a projection under
//     noEmitOnError, and none.
//  2. Move the project through a body edit, a changed signature, a type error, a
//     syntax error, a repair, a new file and a deletion.
//  3. After each step compare status, both streams and every output with a
//     one-shot build, which must succeed on every valid project, and require the
//     first load to serve every edit.
//  4. Require the body edit to check one file, and every file only where the
//     plugin or the option needs it.
//
// @evidence contracts/testing.md#behavioral-verification Drives the real host state and the one-shot build over one project and compares files written to disk.
// @evidence contracts/testing.md#independent-expectations The one-shot build is the contract; its exit statuses and the load and check counts are authored.
// @evidence contracts/testing.md#distinguishing-cases Projection, unknown mutation, noEmitOnError and no plugin each cross edits that keep, change and break types and that change the file list.
// @evidence contracts/testing.md#execution-ownership The Go utility unit owns each temporary project, the host state it closes and the plan its environment names.
func TestBuildServeAnswersAsOneShotBuild(t *testing.T) {
  for _, test := range []struct {
    name         string
    registration int
    options      string
    checked      int
  }{
    {name: "projection", registration: 2, options: `,"declaration":true`, checked: 1},
    {name: "projection without declarations", registration: 2, checked: 1},
    {name: "mutation", registration: 3, options: `,"declaration":true`, checked: 1 + 7},
    {name: "projection under noEmitOnError", registration: 2, options: `,"declaration":true,"noEmitOnError":true`, checked: 1 + 7},
    {name: "no plugin", registration: -1, options: `,"declaration":true`, checked: 1},
  } {
    t.Run(test.name, func(t *testing.T) {
      root := t.TempDir()
      source := func(name string) string { return filepath.Join(root, "src", name) }
      writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"es2020","module":"commonjs","rootDir":"src","outDir":"dist","sourceMap":true,"paths":{"@/*":["./src/*"]}`+test.options+`},"include":["src"]}`)
      writeCheckServeFile(t, source("deep/inner/named.ts"), "export interface Named { id: number }\nexport const name = (): Named => ({ id: 1 });\n")
      writeCheckServeFile(t, source("deep/names.ts"), "export { name, type Named } from \"./inner/named\";\n")
      writeCheckServeFile(t, source("near.ts"), "export type { Named } from \"./deep/inner/named\";\n")
      writeCheckServeFile(t, source("named.ts"), "import { name } from \"@/deep/names\";\nexport const named = name();\n")
      writeCheckServeFile(t, source("trace.ts"), "export function trace(value: unknown): void {}\n")
      dep := func(size string) string {
        return "export interface Shape { size: " + size + " }\nexport const make = () => ({}) as Shape;\n"
      }
      writeCheckServeFile(t, source("dep.ts"), dep("number"))
      main := func(tail string) string {
        return "import { make } from \"@/dep\";\nimport { trace } from \"@/trace\";\nexport { make as again } from \"@/dep\";\ntrace(1);\nexport const made = make();\nexport const size = made.size;\n" + tail
      }
      writeCheckServeFile(t, source("main.ts"), main(""))

      args := []string{"--cwd", root, "--verbose"}
      if test.registration >= 0 {
        plan, err := json.Marshal(map[string]any{"projects": []any{}, "entries": []int{-1}, "registrations": []int{test.registration}})
        if err != nil {
          t.Fatal(err)
        }
        file := filepath.Join(t.TempDir(), "plan.json")
        writeCheckServeFile(t, file, string(plan))
        t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", file)
        args = append(args, "--plugins-json", `[{"name":"probe","stage":"transform"}]`)
      }
      base, ok := parseHostOptions("build-serve", args, nil, nil)
      if !ok {
        t.Fatal("build-serve options rejected")
      }
      state := &checkServeState{command: "build-serve", base: base}
      defer state.close()

      for index, step := range []struct {
        name, file, text string
        loads, checked   int
        status           int
      }{
        {name: "first build", loads: 1},
        {name: "body edit", file: "main.ts", text: main("export function local() { return 1; }\n"), loads: 1, checked: test.checked},
        {name: "changed signature", file: "dep.ts", text: dep("string"), loads: 1},
        {name: "type error", file: "main.ts", text: main("export const wrong: number = \"text\";\n"), loads: 1, status: 2},
        {name: "syntax error", file: "main.ts", text: main("export const = ;\n"), loads: 1, status: 2},
        {name: "repair", file: "main.ts", text: main(""), loads: 1},
        {name: "new file", file: "added.ts", text: "export { size } from \"@/main\";\n", loads: 2},
        {name: "deletion", file: "added.ts", loads: 3},
      } {
        var request checkServeRequest
        if step.file != "" {
          request = checkServeRequest{Changed: []string{source(step.file)}, Complete: true}
          if step.text == "" {
            if err := os.Remove(source(step.file)); err != nil {
              t.Fatal(err)
            }
          } else {
            writeCheckServeFile(t, source(step.file), step.text)
          }
        }
        resident := serveCheckLine(t, state, request)
        written := takeBuildOutput(t, root)
        var stdout, stderr bytes.Buffer
        status := RunBuildWithIO(args, &stdout, &stderr)
        fresh := takeBuildOutput(t, root)
        if status != step.status {
          t.Errorf("%s: the one-shot build ended with %d, want %d: %s", step.name, status, step.status, stderr.String())
        }
        if resident.Status != status || resident.Stdout != stdout.String() || resident.Stderr != stderr.String() {
          t.Errorf("%s: resident (%d, %q, %q), one-shot (%d, %q, %q)", step.name, resident.Status, resident.Stdout, resident.Stderr, status, stdout.String(), stderr.String())
        }
        if !maps.Equal(written, fresh) {
          t.Errorf("%s: resident wrote\n%q\none-shot\n%q", step.name, written, fresh)
        }
        if index == 0 && test.options != "" {
          if !strings.Contains(fresh["main.d.ts"], "size: number") {
            t.Errorf("the one-shot build lost the type: %q", fresh["main.d.ts"])
          }
          if test.registration >= 0 && !strings.Contains(fresh["named.d.ts"], "/near\").Named") {
            t.Errorf("the one-shot build does not name the interface by its nearest module: %q", fresh["named.d.ts"])
          }
        }
        if resident.Telemetry.ProgramLoads != step.loads {
          t.Errorf("%s: %d loads, want %d", step.name, resident.Telemetry.ProgramLoads, step.loads)
        }
        if step.checked != 0 && resident.Telemetry.CheckedFiles != step.checked {
          t.Errorf("%s: checked %d files, want %d", step.name, resident.Telemetry.CheckedFiles, step.checked)
        }
      }
    })
  }
}

// takeBuildOutput returns the project's outputs by name and removes them.
func takeBuildOutput(t *testing.T, root string) map[string]string {
  t.Helper()
  dist := filepath.Join(root, "dist")
  files := map[string]string{}
  err := filepath.WalkDir(dist, func(file string, entry fs.DirEntry, err error) error {
    if err != nil || entry.IsDir() {
      return err
    }
    text, err := os.ReadFile(file)
    name, _ := filepath.Rel(dist, file)
    files[filepath.ToSlash(name)] = string(text)
    return err
  })
  if err != nil && !os.IsNotExist(err) {
    t.Fatal(err)
  }
  if err := os.RemoveAll(dist); err != nil {
    t.Fatal(err)
  }
  return files
}
