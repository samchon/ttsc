package driver_test

import (
  "encoding/base64"
  "encoding/json"
  "path/filepath"
  "strconv"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// preambleEmitPlugin puts four lines before each source, as @ttsc/banner does
// when it is linked into a transform host.
type preambleEmitPlugin struct{}

func (preambleEmitPlugin) SourcePreamble(driver.PluginContext) (string, error) {
  return "// preamble 1\n// preamble 2\n// preamble 3\n// preamble 4\n", nil
}

// prependConstants is a transform that writes seven generated statements before
// the authored ones.
func prependConstants(ec *shimprinter.EmitContext, source *shimast.SourceFile) *shimast.SourceFile {
  f := ec.Factory
  statements := make([]*shimast.Node, 0, 7+len(source.Statements.Nodes))
  for index := range 7 {
    text := strconv.Itoa(index)
    declaration := f.NewVariableDeclaration(f.NewIdentifier("_"+text), nil, nil, f.NewNumericLiteral(text, 0))
    list := f.NewVariableDeclarationList(f.NewNodeList([]*shimast.Node{declaration}), shimast.NodeFlagsConst)
    statements = append(statements, f.NewVariableStatement(nil, list))
  }
  statements = append(statements, source.Statements.Nodes...)
  return f.UpdateSourceFile(source, f.NewNodeList(statements), source.EndOfFileToken).AsSourceFile()
}

// TestEmitPluginTransformMapsOnlyAuthoredLines Verifies the map of a plugin emit
// leads to the authored lines when a preamble, a transform, a shebang and a
// byte order mark all change what surrounds them.
//
// The preamble moves every authored line down, and the map is corrected after
// printing. An inline map lies in the script itself, so that correction rewrites
// a text whose first bytes are already fixed. The script may also hold the text
// of a map trailer as data, which once made its write fail
// (samchon/ttsc#1953).
//
//  1. Load a source with a shebang and two strings that hold the trailer text,
//     behind a preamble of four lines.
//  2. Emit it through a transform that adds statements, with an external map,
//     then with an inline map and a byte order mark.
//  3. Require the leading bytes in order, and the preamble, the added statements
//     and both strings in the script.
//  4. Require mappings to every authored statement and to no later line, from
//     the script and from the declarations the compiler writes beside it.
//
// @evidence contracts/testing.md#behavioral-verification EmitWithPluginTransformer writes a Program loaded with a registered preamble plugin; the script and the decoded map are read.
// @evidence contracts/testing.md#independent-expectations The authored source fixes its lines and strings. This package's own decoder reads the mappings, sharing nothing with the correction.
// @evidence contracts/testing.md#distinguishing-cases An uncorrected map reaches lines beyond the source and one corrected twice loses the last. The trailer text stands within a line and at the start of one, with and without a real inline map.
// @evidence contracts/testing.md#execution-ownership This Go unit loads two small Programs in process and captures the writes in memory.
func TestEmitPluginTransformMapsOnlyAuthoredLines(t *testing.T) {
  const (
    shebang = "#!/usr/bin/env node"
    marker  = "//# sourceMappingURL=data:application/json;base64,"
  )
  held := []string{"\"" + marker + "\" + \"AAAA\"", "`\n" + marker + "not-a-map\n`"}
  // The statements stand on lines 1, 2 and 5.
  source := shebang + "\nexport const trailer = " + held[0] + ";\nexport const lines = " + held[1] + ";\nexport const after = 1;\n"
  for _, row := range []struct {
    options string
    prefix  string
    inline  bool
  }{
    {options: `"sourceMap": true`, prefix: shebang},
    {options: `"inlineSourceMap": true, "emitBOM": true`, prefix: utf8BOM + shebang, inline: true},
  } {
    root := t.TempDir()
    writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin",
    "strict": true,
    "declaration": true,
    "declarationMap": true,
    `+row.options+`
  },
  "files": ["index.ts"]
}
`)
    writeProjectFile(t, root, "index.ts", source)
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true, LinkedPlugins: linkedPlugins(preambleEmitPlugin{})})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("%s: load: diagnostics=%#v err=%v", row.options, diagnostics, err)
    }
    t.Cleanup(func() { _ = program.Close() })
    emitted := map[string]string{}
    if diagnostics, err := program.EmitWithPluginTransformer(prependConstants, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      emitted[filepath.Base(string(file))] = text
      return nil
    }); err != nil || len(diagnostics) != 0 {
      t.Fatalf("%s: emit: diagnostics=%#v err=%v", row.options, diagnostics, err)
    }

    script := emitted["index.js"]
    if !strings.HasPrefix(script, row.prefix) || strings.Count(script, utf8BOM) != strings.Count(row.prefix, utf8BOM) {
      t.Errorf("%s: the script does not begin with %q alone:\n%q", row.options, row.prefix, script)
    }
    for _, want := range append([]string{"// preamble 1", "// preamble 4", "const _0 = 0;", "const _6 = 6;"}, held...) {
      if !strings.Contains(script, want) {
        t.Errorf("%s: the script lost %q:\n%s", row.options, want, script)
      }
    }
    mapText, external := emitted["index.js.map"]
    if external == row.inline {
      t.Fatalf("%s: wrote %v", row.options, sortedKeys(emitted))
    }
    last := strings.TrimRight(script[strings.LastIndex(script, "\n//# ")+1:], "\r\n")
    if row.inline {
      raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(last, marker))
      if err != nil {
        t.Fatalf("%s: the inline map is not base64: %v in %q", row.options, err, last)
      }
      mapText = string(raw)
    } else if last != "//# sourceMappingURL=index.js.map" {
      t.Errorf("%s: the script ends with %q", row.options, last)
    }

    for artifact, mapText := range map[string]string{"script": mapText, "declaration": emitted["index.d.ts.map"]} {
      var parsed struct {
        Version  int      `json:"version"`
        Sources  []string `json:"sources"`
        Mappings string   `json:"mappings"`
      }
      if err := json.Unmarshal([]byte(mapText), &parsed); err != nil {
        t.Fatalf("%s: the %s map is not JSON: %v\n%s", row.options, artifact, err, mapText)
      }
      if parsed.Version != 3 || len(parsed.Sources) != 1 || parsed.Sources[0] != "../index.ts" {
        t.Errorf("%s: the %s map is of version %d over %v", row.options, artifact, parsed.Version, parsed.Sources)
      }
      seen := map[int]bool{}
      for _, segment := range parseMappings(parsed.Mappings) {
        seen[segment.srcLine] = true
      }
      for line := range seen {
        if line < 0 || line > 5 {
          t.Errorf("%s: a %s mapping leads to line %d of a source with lines 0 to 5", row.options, artifact, line)
        }
      }
      if !seen[1] || !seen[2] || !seen[5] {
        t.Errorf("%s: %s mappings lead only to lines %v", row.options, artifact, seen)
      }
    }
  }
}
