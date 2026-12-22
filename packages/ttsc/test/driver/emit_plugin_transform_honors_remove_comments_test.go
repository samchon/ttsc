package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitWithPluginTransformerHonorsRemoveComments Verifies comment removal suppresses the
// authored marker while preserving the generated source-map trailer.
//
// EmitWithPluginTransformers hand-assembles printing via PrintFileWithSourceMap.
// That helper forwards SourceMap / InlineSourceMap / InlineSources into
// PrinterOptions and must forward RemoveComments too; otherwise
// `removeComments: true` in tsconfig would be silently ignored whenever a plugin
// transform ran — comments would survive in the emitted JS even though a plain
// (no-plugin) emit strips them. Pairing removeComments with sourceMap is the
// common production shape: both options are consulted in the same PrinterOptions
// construction.
//
//  1. Compile a project with removeComments + sourceMap whose source carries a
//     distinctive line comment.
//  2. Emit through EmitWithPluginTransformer (identity transform is enough to
//     take the plugin path).
//  3. Assert the authored comment is absent from the JS while the
//     sourceMappingURL trailer (written as a printer comment after print) remains.
//
// @evidence contracts/testing.md#behavioral-verification Runs actual plugin-lane emission with removeComments and sourceMap, requiring absent authored comment plus retained trailer and map.
// @evidence contracts/testing.md#independent-expectations The independently authored marker must disappear while literal source-map artifact/trailer must remain according to configured options.
// @evidence contracts/testing.md#distinguishing-cases An authored ordinary comment contrasts the generated source-map trailer; retained-comment control belongs to the printer-options matrix.
// @evidence contracts/testing.md#execution-ownership The owning driver Go unit directly runs the actual emitter with identity transform, local writes and private Program cleanup, without a product executable.
func TestEmitWithPluginTransformerHonorsRemoveComments(t *testing.T) {
  const marker = "TTSC_REMOVE_COMMENTS_MARKER"
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin",
    "sourceMap": true,
    "removeComments": true,
    "strict": true
  },
  "files": ["index.ts"]
}
`)
  writeProjectFile(t, root, "index.ts", "// "+marker+"\nexport const a = 0;\n")
  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  defer prog.Close()

  transform := func(ec *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
    return sf
  }

  emitted := map[string]string{}
  if _, err := prog.EmitWithPluginTransformer(transform, func(fileName shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    emitted[filepath.Base(string(fileName))] = text
    return nil
  }); err != nil {
    t.Fatal(err)
  }

  js := emitted["index.js"]
  if js == "" {
    t.Fatalf("index.js was not emitted: %#v keys", keysOf(emitted))
  }
  if strings.Contains(js, marker) {
    t.Fatalf("removeComments was ignored on the plugin-transform emit path; marker still present:\n%s", js)
  }
  if !strings.Contains(js, "//# sourceMappingURL=index.js.map") {
    t.Fatalf("index.js missing sourceMappingURL trailer (source maps must still emit):\n%s", js)
  }
  if emitted["index.js.map"] == "" {
    t.Fatalf("index.js.map was not emitted; only got %v", keysOf(emitted))
  }
}
