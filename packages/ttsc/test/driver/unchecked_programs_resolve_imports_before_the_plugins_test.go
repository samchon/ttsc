package driver_test

import (
  "maps"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// aliasRewritePlugin changes trees in place as the paths and strip plugins do:
// it rewrites "@/" specifiers and removes calls of trace.
type aliasRewritePlugin struct{ file string }

func (plugin aliasRewritePlugin) ApplyProgram(program *driver.Program, _ driver.PluginContext) error {
  for _, file := range program.SourceFiles() {
    if plugin.file != "" && filepath.Base(string(file.FileName())) != plugin.file {
      continue
    }
    file.Statements.Nodes = slices.DeleteFunc(file.Statements.Nodes, func(node *shimast.Node) bool {
      return node.Kind == shimast.KindExpressionStatement && isCallOf(node.Expression(), "trace")
    })
    for _, specifier := range file.Imports() {
      if target, ok := strings.CutPrefix(specifier.Text(), "@/"); ok {
        specifier.AsStringLiteral().Text = "./" + target
        specifier.Flags |= shimast.NodeFlagsSynthesized
        specifier.Loc = shimcore.UndefinedTextRange()
      }
    }
  }
  return nil
}

// aliasProjectionPlugin declares its change a projection of source text, so a
// resident generation resolves only the imports before it.
type aliasProjectionPlugin struct{ aliasRewritePlugin }

func (aliasProjectionPlugin) CheckProgram(*driver.Program, driver.PluginContext) error { return nil }

func (aliasProjectionPlugin) SourceTransform(driver.PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  panic("an emit of the whole project must apply the plugin to its Program")
}

func isCallOf(node *shimast.Node, name string) bool {
  if node.Kind != shimast.KindCallExpression {
    return false
  }
  callee := node.AsCallExpression().Expression
  return callee.Kind == shimast.KindIdentifier && callee.Text() == name
}

// Verifies that a transform reads the same imported types with and without
// a prior check, even after a linked plugin rewrites their specifiers.
//
// The checker resolves an import when it is first asked, by the text of its
// specifier. A check asks for every import before the plugins run. Without one
// the first question came after them, the rewritten specifier named no module,
// and a validator was generated for `any` (samchon/ttsc#2911).
//
//  1. Write a project that reaches one interface through each kind of import,
//     the same text once more under `// @ts-nocheck`, a re-exported type, a
//     const enum, and an import whose only use the plugin removes.
//  2. With and without --noCheck, and with and without the rewriting plugin,
//     run a transform that asks the checker for each type: after a report, in a
//     host that asks for no report, in a resident generation and after a linked
//     check.
//  3. Require the members of the interface for every import, no type in the
//     JavaScript, and equal outputs of all emits that ran the same plugins.
//  4. Rewrite imports in two passes. Emit the enum user alone on either side
//     of a report of a missing global in another file.
//
// @evidence contracts/testing.md#behavioral-verification Real programs load, run linked hooks and emit. The host transform observes imported types. Writers capture scripts and declarations before and after a separate diagnostic query.
// @evidence contracts/testing.md#independent-expectations The interface fixes each description. High has value 3 and the const enum leaves no runtime import. ES2015 lacks Disposable for using.
// @evidence contracts/testing.md#distinguishing-cases Whole emits must supply every source's two outputs. Targeted writes must agree on the enum value. A global in another file must leave the gate open. A missing module, a failed write and incorrect emitted code have distinct assertions.
// @evidence contracts/testing.md#execution-ownership Go test/driver calls the compiler library in process over a temporary project and writes no output.
func TestUncheckedProgramsResolveImportsBeforeThePlugins(t *testing.T) {
  const (
    described = "id: string; open: boolean"
    reader    = `import type { Shop } from "@/lib/index";
import type * as space from "@/lib/index";
import type { Shop as Star } from "@/lib/star";
import { make } from "@/lib/index";
declare function describe<T>(): string;
export const named = describe<Shop>();
export const namespaced = describe<space.Shop>();
export const star = describe<Star>();
export const typed = describe<import("@/lib/index").Shop>();
export const queried = describe<typeof import("@/lib/index").shop>();
export const made = make();
export const inferred = describe<typeof made>();
export const lazy = async () => {
  const loaded = await import("@/lib/index");
  return describe<typeof loaded.shop>();
};
`
    questions = 7
  )
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es2015"],"skipDefaultLibCheck":true,"types":[],"strict":true,"module":"commonjs","target":"es2020","rootDir":".","outDir":"dist","declaration":true,"paths":{"@/*":["./*"]}},"files":["alias.ts","silent.ts","reexport.ts","constant.ts","removed.ts"]}`)
  writeProjectFile(t, root, "lib/index.ts", "export interface Shop { id: string; open: boolean }\nexport const enum Level { High = 3 }\nexport const shop: Shop = { id: \"a\", open: true };\nexport const make = (): Shop => shop;\nexport const trace = (): void => {};\n")
  writeProjectFile(t, root, "lib/star.ts", "export * from \"@/lib/index\";\n")
  writeProjectFile(t, root, "alias.ts", reader)
  writeProjectFile(t, root, "silent.ts", "// @ts-nocheck\n"+reader)
  writeProjectFile(t, root, "reexport.ts", "import { Shop } from \"@/lib/index\";\nexport { Shop };\nexport { Shop as Again, shop } from \"@/lib/index\";\n")
  writeProjectFile(t, root, "constant.ts", "import { Level } from \"@/lib/index\";\nexport const level = Level.High;\n")
  writeProjectFile(t, root, "removed.ts", "import { trace } from \"@/lib/index\";\ntrace();\nexport const kept = 1;\n")

  for _, plugins := range []struct {
    name   string
    linked []any
  }{
    {"no plugin", nil},
    {"a rewriting plugin", []any{aliasRewritePlugin{}}},
    {"a projecting plugin", []any{aliasProjectionPlugin{}}},
  } {
    var first map[string]string
    for _, arguments := range [][]string{{}, {"--noCheck"}} {
      for _, host := range []string{"after a report", "without a report", "resident", "check"} {
        name := strings.Join(append([]string{plugins.name, host}, arguments...), ", ")
        program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{
          ForceEmit:     host != "check",
          ForceNoEmit:   host == "check",
          ReadOnly:      host == "resident",
          TsgoArgs:      arguments,
          LinkedPlugins: linkedPlugins(plugins.linked...),
        })
        if err != nil || len(diagnostics) != 0 {
          t.Fatalf("%s: load: %v %v", name, err, diagnostics)
        }
        if host == "after a report" {
          if found := program.Diagnostics(); len(found) != 0 {
            t.Errorf("%s: the project is not clean: %v", name, found)
          }
        }
        emitter := program
        if host == "resident" {
          if emitter, err = program.EmitGeneration(); err != nil {
            t.Fatalf("%s: %v", name, err)
          }
        }

        descriptions := map[string][]string{}
        transform := func(ec *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile {
          source := filepath.Base(string(file.FileName()))
          var visitor *shimast.NodeVisitor
          visitor = ec.NewNodeVisitor(func(node *shimast.Node) *shimast.Node {
            if node == nil || !isCallOf(node, "describe") {
              return visitor.VisitEachChild(node)
            }
            text := describeMembers(emitter, node.AsCallExpression().TypeArguments.Nodes[0])
            descriptions[source] = append(descriptions[source], text)
            return ec.Factory.NewStringLiteral(text, 0)
          })
          return visitor.VisitSourceFile(file)
        }
        outputs := map[string]string{}
        if host == "check" {
          if err := program.CheckLinkedPlugins(); err != nil {
            t.Fatalf("%s: %v", name, err)
          }
          for _, file := range program.TSProgram.SourceFiles() {
            if !file.IsDeclarationFile {
              transform(shimprinter.NewEmitContext(), file)
            }
          }
        } else if found, err := emitter.EmitWithPluginTransformers([]driver.PluginTransform{transform}, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
          outputs[filepath.Base(string(file))] = text
          return nil
        }); err != nil || len(found) != 0 {
          t.Errorf("%s: emit: %v %v", name, err, found)
        }

        for _, source := range []string{"alias.ts", "silent.ts"} {
          if got := descriptions[source]; len(got) != questions || slices.ContainsFunc(got, func(text string) bool { return text != described }) {
            t.Errorf("%s: %s: the checker answered %q, want %d times %q", name, source, got, questions, described)
          }
        }
        if host != "check" {
          for _, source := range []string{"alias", "silent", "reexport", "constant", "removed", "index", "star"} {
            for _, extension := range []string{".js", ".d.ts"} {
              if outputs[source+extension] == "" {
                t.Fatalf("%s: missing %s%s in whole emit", name, source, extension)
              }
            }
          }
          target := emitter.SourceFile(filepath.Join(root, "constant.ts"))
          if target == nil {
            t.Fatal("missing constant.ts")
          }
          single := map[string]string{}
          _, found, err := emitter.EmitFile(nil, target, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
            single[filepath.Base(string(file))] = text
            return nil
          })
          if err != nil || len(found) != 0 || len(single) != 2 {
            t.Errorf("%s: file emit returned %v, %v, %v", name, single, found, err)
          }
          for _, file := range []string{"constant.d.ts", "constant.js"} {
            if single[file] == "" {
              t.Fatalf("%s: missing %s in file emit", name, file)
            }
          }
          if single["constant.d.ts"] != outputs["constant.d.ts"] {
            t.Errorf("%s: file and whole declarations differ", name)
          }
          script := single["constant.js"]
          if !strings.Contains(script, "exports.level = 3") || strings.Contains(script, "require(") {
            t.Errorf("%s: file emit lost the imported enum value: %q", name, script)
          } else if script != outputs["constant.js"] {
            t.Errorf("%s: file and whole scripts differ: %q and %q", name, script, outputs["constant.js"])
          }
          for output, want := range map[string]map[string]bool{
            "alias.d.ts":  {": any": false},
            "silent.d.ts": {": any": false},
            "reexport.js": {"Shop": false, "Again": false, "shop": true},
            "constant.js": {"exports.level = 3": true, "require(": false},
          } {
            for text, present := range want {
              if strings.Contains(outputs[output], text) != present {
                t.Errorf("%s: %s contains %q: %v, want %v\n%s", name, output, text, !present, present, outputs[output])
              }
            }
          }
          if first == nil {
            first = outputs
          } else if !maps.Equal(outputs, first) {
            for output, text := range outputs {
              if _, ok := first[output]; !ok {
                t.Errorf("%s: first emit omitted %s", name, output)
              } else if text != first[output] {
                t.Errorf("%s: %s holds\n%s\nand after a complete check\n%s", name, output, text, first[output])
              }
            }
            for output := range first {
              if _, ok := outputs[output]; !ok {
                t.Errorf("%s: current emit omitted %s", name, output)
              }
            }
          }
        }
        if emitter != program {
          if err := emitter.Close(); err != nil {
            t.Error(err)
          }
        }
        if err := program.Close(); err != nil {
          t.Error(err)
        }
      }
    }
  }

  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es2015"],"skipDefaultLibCheck":true,"types":[],"strict":true,"module":"commonjs","target":"es2020","rootDir":".","outDir":"dist","noEmitOnError":true,"paths":{"@/*":["./*"]}},"files":["constant.ts","using.ts"]}`)
  writeProjectFile(t, root, "using.ts", "import { trace } from \"@/lib/index\";\nexport function run(): void { using held = null; trace(); }\n")
  for _, first := range []bool{false, true} {
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{
      LinkedPlugins: linkedPlugins(aliasRewritePlugin{file: "using.ts"}, aliasProjectionPlugin{}),
    })
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("load gated project: %v %v", err, diagnostics)
    }
    report := func() {
      t.Helper()
      if got := program.Diagnostics(); len(got) != 1 || got[0].Code != 2318 {
        t.Errorf("report first %v: expected only TS2318, got %v", first, got)
      }
    }
    if first {
      report()
    }
    if err := program.CheckLinkedPlugins(); err != nil {
      t.Fatal(err)
    }
    target := program.SourceFile(filepath.Join(root, "constant.ts"))
    if target == nil {
      t.Fatal("missing gated constant.ts")
    }
    var scripts []string
    result, got, err := program.EmitFile(nil, target, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      if filepath.Base(string(file)) != "constant.js" {
        t.Errorf("report first %v: unexpected gated output %s", first, file)
      }
      scripts = append(scripts, text)
      return nil
    })
    if err == nil && result != nil && result.EmitSkipped && len(scripts) == 0 && len(got) == 1 &&
      got[0].Code == 2307 && strings.Contains(got[0].Message, "'./lib/index'") {
      t.Errorf("report first %v: gated file lost its alias: %v", first, got)
    } else if err != nil || result == nil || result.EmitSkipped || len(got) != 0 || len(scripts) != 1 {
      t.Errorf("report first %v: expected one clean gated write, got %v %v %v", first, scripts, got, err)
    } else if !strings.Contains(scripts[0], "exports.level = 3") || strings.Contains(scripts[0], "require(") {
      t.Errorf("report first %v: wrong gated enum output %q", first, scripts[0])
    }
    if !first {
      report()
    }
    if got := program.DiagnosticsForFiles([]*shimast.SourceFile{target}); len(got) != 0 {
      t.Errorf("report first %v: selected alias user reported %v", first, got)
    }
    _, got, err = program.EmitAllRaw(func(file shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
      t.Errorf("report first %v: project gate wrote %s", first, file)
      return nil
    })
    if err != nil || len(got) != 1 || got[0].Code != 2318 {
      t.Errorf("report first %v: project gate expected only TS2318, got %v, %v", first, got, err)
    }
    if got := target.Imports()[0].Text(); got != "./lib/index" {
      t.Errorf("report first %v: check left %q on the transformed tree", first, got)
    }
    if err := program.Close(); err != nil {
      t.Error(err)
    }
  }
}

// describeMembers prints the members of a type as its checker knows them, or
// the type itself when it has none, as `any` does.
func describeMembers(program *driver.Program, node *shimast.Node) string {
  target := program.Checker.GetTypeFromTypeNode(node)
  members := []string{}
  for _, member := range program.Checker.GetPropertiesOfType(target) {
    members = append(members, shimast.SymbolNameOf(member)+": "+program.Checker.TypeToString(program.Checker.GetTypeOfSymbol(member)))
  }
  if len(members) == 0 {
    return program.Checker.TypeToString(target)
  }
  return strings.Join(members, "; ")
}
