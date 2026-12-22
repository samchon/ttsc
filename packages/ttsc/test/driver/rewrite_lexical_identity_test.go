package driver_test

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverRewriteLexicalIdentity Verifies emitted call identity through both
// public rewrite emit operations.
//
// One Program serves whole-program, targeted and raw emission. Marker data and
// call-shaped strings, comments, regex and template text coexist with
// executable template substitutions, nested calls and distinct receiver names,
// so a rewrite that follows the text instead of the syntax changes a line it
// must keep.
//
//  1. Load the authored sources and register ordered replacements.
//  2. Emit with EmitAll and with EmitFile, and require each exported line.
//  3. Check raw output, map preservation, genuine marker idempotence and writer
//     errors.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram, RewriteSet, EmitAll and EmitFile produce the JavaScript whose complete export lines are required; raw output retains its calls, maps stay byte-identical, a rewritten output is unchanged on repeat and a writer failure becomes an emit diagnostic.
// @evidence contracts/testing.md#independent-expectations Each expected line is the authored source line with the registered replacement text written into it by hand; no emitted text supplies an expectation.
// @evidence contracts/testing.md#distinguishing-cases Marker strings and nonheader comments, quoted, template, regex and comment call decoys, a longer Unicode root and a qualified receiver contrast with live calls, an executable template substitution, nested arguments and a callee-only outer replacement.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the compiler library in process over a temporary project; the end-to-end suite owns running emitted modules in Node.
func TestDriverRewriteLexicalIdentity(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin",
    "strict": true,
    "sourceMap": true
  },
  "files": ["marker.ts", "contexts.ts"]
}
`)
  writeProjectFile(t, root, "marker.ts", `const plugin = { make(): string { return "original"; } };
export const marker = "/* @ttsc-rewritten */";
// /* @ttsc-rewritten */
/* @ttsc-rewritten */
export const value = plugin.make();
`)
  writeProjectFile(t, root, "contexts.ts", strings.ReplaceAll(`const plugin = { ns: { make(...input: unknown[]): string { return "original"; } } };
const holder = { plugin };
const 橘plugin = { ns: { make(): string { return "adjacent"; } } };
const 플러그인 = { 네임: { 만들기(input: string): string { return input; } } };
export const quoted = "plugin.ns.make()";
export const templateText = 'plugin.ns.make()';
export const regexText = /plugin.ns.make()/.source;
export const receiver = holder.plugin.ns.make();
export const adjacent = 橘plugin.ns.make();
// plugin.ns.make()
/* plugin.ns.make() */
export const first = plugin.ns
  .make({ nested: ")", regex: (() => /[)}]/)() }, 'x${/}/.test("}") ? "yes" : "no"}');
export const templateExpression = 'before plugin.ns.make() ${plugin.ns.make("inside")} after';
export const nested = plugin.ns.make(plugin.ns.make("inner"));
export const unicode = 플러그인.네임.만들기("unicode");
`, "'", "`"))
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diagnostics) != 0 || program == nil {
    t.Fatalf("LoadProgram: diagnostics=%#v err=%v", diagnostics, err)
  }
  defer program.Close()
  rewrites := driver.NewRewriteSet()
  marker := program.SourceFile(filepath.Join(root, "marker.ts"))
  contexts := program.SourceFile(filepath.Join(root, "contexts.ts"))
  if marker == nil || contexts == nil {
    t.Fatal("SourceFile did not find both lexical sources")
  }
  rewrites.Add(driver.Rewrite{File: marker, RootName: "plugin", Method: "make", Replacement: `"marker-replaced"`, ConsumeParens: true})
  for _, replacement := range []struct {
    text    string
    consume bool
  }{
    {`"first"`, true}, {`"inside"`, true}, {`(input => "outer:" + input)`, false}, {`"inner"`, true},
  } {
    rewrites.Add(driver.Rewrite{File: contexts, RootName: "plugin", Namespaces: []string{"ns"}, Method: "make", Replacement: replacement.text, ConsumeParens: replacement.consume})
  }
  rewrites.Add(driver.Rewrite{File: contexts, RootName: "플러그인", Namespaces: []string{"네임"}, Method: "만들기", Replacement: `"unicode-replaced"`, ConsumeParens: true})

  raw := map[string]string{}
  _, rawDiagnostics, rawErr := program.EmitAllRaw(func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    raw[filepath.Base(string(name))] = text
    return nil
  })
  if rawErr != nil || len(rawDiagnostics) != 0 {
    t.Errorf("raw emit: diagnostics=%#v err=%v", rawDiagnostics, rawErr)
  }
  if !strings.Contains(raw["marker.js"], "plugin.make()") || !strings.Contains(raw["contexts.js"], "plugin.ns.make(\"inner\")") {
    t.Error("raw emission did not preserve registered calls")
  }

  expected := map[string][]string{
    "marker": {
      `exports.marker = "/* @ttsc-rewritten */";`,
      `exports.value = "marker-replaced";`,
    },
    "contexts": {
      `exports.quoted = "plugin.ns.make()";`,
      "exports.templateText = `plugin.ns.make()`;",
      `exports.regexText = /plugin.ns.make()/.source;`,
      `exports.receiver = holder.plugin.ns.make();`,
      `exports.adjacent = 橘plugin.ns.make();`,
      `// plugin.ns.make()`,
      `/* plugin.ns.make() */`,
      `exports.first = "first";`,
      "exports.templateExpression = `before plugin.ns.make() ${\"inside\"} after`;",
      `exports.nested = (input => "outer:" + input)("inner");`,
      `exports.unicode = "unicode-replaced";`,
    },
  }
  for _, mode := range []string{"all", "file"} {
    emitted := map[string]string{}
    writer := func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      emitted[filepath.Base(string(name))] = text
      return nil
    }
    if mode == "all" {
      _, diagnostics, err = program.EmitAll(rewrites, writer)
      if err != nil || len(diagnostics) != 0 {
        t.Errorf("%s emit: diagnostics=%#v err=%v", mode, diagnostics, err)
      }
    } else {
      for _, target := range []string{"marker.ts", "contexts.ts"} {
        _, diagnostics, err = program.EmitFile(rewrites, program.SourceFile(filepath.Join(root, target)), writer)
        if err != nil || len(diagnostics) != 0 {
          t.Errorf("%s/%s emit: diagnostics=%#v err=%v", mode, target, diagnostics, err)
        }
        if target == "marker.ts" && len(emitted) != 2 {
          t.Errorf("one target wrote %v, want its script and map", sortedKeys(emitted))
        }
      }
    }
    for source, lines := range expected {
      t.Run(mode+"/"+source, func(t *testing.T) {
        js := emitted[source+".js"]
        if js == "" {
          t.Fatal("missing JavaScript output")
        }
        if emitted[source+".js.map"] == "" || emitted[source+".js.map"] != raw[source+".js.map"] {
          t.Error("rewrite changed or omitted the native source map")
        }
        if !strings.HasPrefix(js, "\"use strict\";\n"+driver.RewriteSentinel+"\n") {
          t.Error("registered output omitted the actual header marker")
        } else {
          repeated, err := driverApplyRewrites(filepath.Join(root, "bin", source+".js"), js, string(program.SourceFile(filepath.Join(root, source+".ts")).FileName()), rewrites, map[string]int{})
          if err != nil || repeated != js {
            t.Errorf("genuine already-rewritten output changed: err=%v\n%s", err, repeated)
          }
        }
        for _, line := range lines {
          if !strings.Contains(js, line+"\n") {
            t.Errorf("output lacks the line %s\n%s", line, js)
          }
        }
      })
    }
  }
  _, diagnostics, err = program.EmitFile(rewrites, marker, func(shimtspath.RootedFilePath, string, *shimcompiler.WriteFileData) error {
    return fmt.Errorf("lexical writer failure")
  })
  writerFailure := false
  for _, diagnostic := range diagnostics {
    if strings.Contains(diagnostic.Message, "lexical writer failure") {
      writerFailure = true
    }
  }
  if err != nil || !writerFailure {
    t.Errorf("writer error was not reported as emit diagnostic: diagnostics=%#v err=%v", diagnostics, err)
  }
}
