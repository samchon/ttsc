package driver_test

import (
  "encoding/base64"
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitWithPluginTransformerKeepsASourceMapMarkerTheProgramHolds verifies a
// preamble emit writes a JavaScript output whose code holds the inline source
// map marker, and corrects only the map the emitter wrote (samchon/ttsc#1953).
//
// The marker text is ordinary data for a program that builds a trailer. Read as
// a trailer, it failed to decode, and the output's write failed with it even
// though `inlineSourceMap` was off.
//
//  1. Register the four-line preamble plugin and load a project whose source
//     holds the marker mid-line in a string and at a line start inside a
//     template.
//  2. Emit through EmitWithPluginTransformer under `sourceMap`, then under
//     `inlineSourceMap`.
//  3. Assert the JavaScript is written with both strings intact, and that its
//     map, the `.js.map` file or the trailer line, maps only authored lines.
//
// @evidence contracts/testing.md#behavioral-verification Emits a real preamble program through the identity-transform route in both map modes and asserts the write succeeds, both authored strings survive byte for byte, and the decoded external or inline map points only at authored lines, including the first and the last.
// @evidence contracts/testing.md#independent-expectations The authored source fixes the literal strings and its five lines; the four injected lines would shift a map to lines 4 and above; the test decodes maps and VLQ itself rather than calling production correction.
// @evidence contracts/testing.md#distinguishing-cases A mid-line marker and a line-start marker followed by more code, under external maps where no inline map exists and under inline maps where only the final trailer is one.
// @evidence contracts/testing.md#execution-ownership The owning Go driver unit loads each temporary project in process through the actual registered plugin, compiler and emitter APIs, records writes in memory and closes each Program.
func TestEmitWithPluginTransformerKeepsASourceMapMarkerTheProgramHolds(t *testing.T) {
  const marker = "//# sourceMappingURL=data:application/json;base64,"
  source := "export const trailer = \"" + marker + "\" + \"AAAA\";\n" +
    "export const lines = `\n" +
    marker + "not-a-map\n" +
    "`;\n" +
    "export const after = 1;\n"
  for _, mode := range []string{"sourceMap", "inlineSourceMap"} {
    t.Run(mode, func(t *testing.T) {
      resetLinkedPluginRegistry()
      driver.RegisterPlugin(preambleEmitPlugin{})
      t.Setenv(driver.LinkedPluginsEnv, `[{"name":"preamble","stage":"transform","config":{}}]`)
      root := t.TempDir()
      writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin",
    "`+mode+`": true,
    "strict": true
  },
  "files": ["index.ts"]
}
`)
      writeProjectFile(t, root, "index.ts", source)
      prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
      if err != nil {
        t.Fatal(err)
      }
      if len(diags) != 0 {
        t.Fatalf("unexpected config diagnostics: %#v", diags)
      }
      defer prog.Close()
      if prog.SourcePreamble == "" {
        t.Fatal("source preamble was not applied to the program")
      }
      identity := func(_ *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
        return sf
      }
      emitted := map[string]string{}
      if _, err := prog.EmitWithPluginTransformer(identity, func(fileName shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
        emitted[filepath.Base(string(fileName))] = text
        return nil
      }); err != nil {
        t.Fatalf("emit failed: %v", err)
      }
      js, written := emitted["index.js"]
      if !written {
        t.Fatalf("index.js was not written; got %v", keysOf(emitted))
      }
      for _, held := range []string{"\"" + marker + "\" + \"AAAA\"", "`\n" + marker + "not-a-map\n`"} {
        if !strings.Contains(js, held) {
          t.Fatalf("index.js lost the program's string %q:\n%s", held, js)
        }
      }
      mapText := emitted["index.js.map"]
      if mode == "inlineSourceMap" {
        if mapText != "" {
          t.Fatal("an inline map project wrote a map file")
        }
        lines := strings.Split(strings.TrimRight(js, "\r\n"), "\n")
        trailer := lines[len(lines)-1]
        if !strings.HasPrefix(trailer, marker) {
          t.Fatalf("index.js does not end with an inline map trailer: %q", trailer)
        }
        raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(trailer, marker))
        if err != nil {
          t.Fatalf("the inline map is not base64: %v", err)
        }
        mapText = string(raw)
      }
      if mapText == "" {
        t.Fatalf("no map was emitted; got %v", keysOf(emitted))
      }
      var parsed struct {
        Mappings string `json:"mappings"`
      }
      if err := json.Unmarshal([]byte(mapText), &parsed); err != nil {
        t.Fatalf("the map is not valid JSON: %v", err)
      }
      seen := map[int]bool{}
      for _, segment := range parseMappings(parsed.Mappings) {
        if segment.srcLine < 0 || segment.srcLine > 4 {
          t.Fatalf("a mapping points at source line %d; the four-line preamble shift was not corrected (authored lines are 0-4)", segment.srcLine)
        }
        seen[segment.srcLine] = true
      }
      if !seen[0] || !seen[4] {
        t.Fatalf("expected mappings to authored lines 0 and 4, got %v", seen)
      }
    })
  }
}
