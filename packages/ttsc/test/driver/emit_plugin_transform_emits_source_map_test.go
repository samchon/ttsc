package driver_test

import (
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

// TestEmitWithPluginTransformerEmitsSourceMap Verifies synthetic statement expansion retains
// source-map output and mappings to all three authored source lines.
//
// A plugin transform can expand one source statement into many emitted lines, so
// `sourceMap: true` must still yield a `.js.map` next to the `.js` and a trailing
// `//# sourceMappingURL=` comment — exactly as a plain tsgo build does. The
// hand-assembled emit pipeline in EmitWithPluginTransformers must write the map
// as well as the JavaScript, or every transformed file would silently lose its
// source map. This pins the map.
//
//  1. Compile a `sourceMap: true` project whose plugin transform prepends fifty
//     synthetic statements before the three authored source statements.
//  2. Emit through EmitWithPluginTransformer.
//  3. Assert the `.js` carries the sourceMappingURL trailer and the emitted
//     `.js.map` is a populated v3 map whose decoded source-line set is exactly 0, 1 and 2.
//
// @evidence contracts/testing.md#behavioral-verification Runs actual fifty-statement injection, requires first/last injected controls, JS trailer and decoded populated v3 map naming index.ts; decoded mappings must cover exactly authored lines zero through two.
// @evidence contracts/testing.md#independent-expectations Three literal source statements independently establish source-line set; test-local VLQ decoder and authored injected endpoint statements establish separate transformation and mapping controls.
// @evidence contracts/testing.md#distinguishing-cases Expanded positionless statements coexist with three original mapped lines, rejecting missing injection, collapse-to-one-line mapping and shifted coordinates.
// @evidence contracts/testing.md#execution-ownership The owning driver Go unit invokes actual visitor/compiler APIs on a private Program and captures/decodes writes, with deferred close and no runtime process.
func TestEmitWithPluginTransformerEmitsSourceMap(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin",
    "sourceMap": true,
    "strict": true
  },
  "files": ["index.ts"]
}
`)
  // Three authored statements on distinct lines (0, 1, 2). A single-line source
  // would make the "maps to the right line" assertion below unfalsifiable —
  // every mapping would be line 0 trivially. With three lines a collapse-to-one
  // or off-by-N bug produces the wrong source-line set and fails.
  writeProjectFile(t, root, "index.ts", "export const a = 0;\nexport const b = 1;\nexport const c = 2;\n")
  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  defer prog.Close()

  // Transform: prepend 50 synthetic `const _k = k;` statements before the three
  // authored statements, expanding the output while retaining their source
  // coordinates.
  transform := func(ec *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
    var visitor *shimast.NodeVisitor
    visit := func(node *shimast.Node) *shimast.Node {
      if node != nil && node.Kind == shimast.KindSourceFile {
        visited := visitor.VisitEachChild(node).AsSourceFile()
        injected := make([]*shimast.Node, 0, 50)
        for k := 0; k < 50; k++ {
          name := ec.Factory.NewIdentifier("_" + strconv.Itoa(k))
          init := ec.Factory.NewNumericLiteral(strconv.Itoa(k), 0)
          decl := ec.Factory.NewVariableDeclaration(name, nil, nil, init)
          list := ec.Factory.NewVariableDeclarationList(ec.Factory.NewNodeList([]*shimast.Node{decl}), shimast.NodeFlagsConst)
          injected = append(injected, ec.Factory.NewVariableStatement(nil, list))
        }
        stmts := append(injected, visited.Statements.Nodes...)
        return ec.Factory.UpdateSourceFile(visited, ec.Factory.NewNodeList(stmts), visited.EndOfFileToken)
      }
      return visitor.VisitEachChild(node)
    }
    visitor = ec.NewNodeVisitor(visit)
    return visitor.VisitSourceFile(sf)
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
  if !strings.Contains(js, "const _0 = 0;") || !strings.Contains(js, "const _49 = 49;") {
    t.Fatalf("source-map test did not emit the synthetic expansion:\n%s", js)
  }
  if !strings.Contains(js, "//# sourceMappingURL=index.js.map") {
    t.Fatalf("index.js missing sourceMappingURL trailer:\n%s", js)
  }

  mapText := emitted["index.js.map"]
  if mapText == "" {
    t.Fatalf("index.js.map was not emitted; only got %v", keysOf(emitted))
  }
  var parsed struct {
    Version  int      `json:"version"`
    Sources  []string `json:"sources"`
    Mappings string   `json:"mappings"`
  }
  if err := json.Unmarshal([]byte(mapText), &parsed); err != nil {
    t.Fatalf("index.js.map is not valid JSON: %v\n%s", err, mapText)
  }
  if parsed.Version != 3 {
    t.Fatalf("source map version = %d, want 3:\n%s", parsed.Version, mapText)
  }
  if parsed.Mappings == "" {
    t.Fatalf("source map has empty mappings:\n%s", mapText)
  }
  foundSource := false
  for _, s := range parsed.Sources {
    if strings.HasSuffix(filepath.ToSlash(s), "index.ts") {
      foundSource = true
    }
  }
  if !foundSource {
    t.Fatalf("source map sources do not reference index.ts: %v", parsed.Sources)
  }

  // Presence is not enough: decode the mappings and prove they point at the real
  // authored lines. The three statements live on source lines 0, 1, 2; the 50
  // synthetic statements the transform prepended are positionless and contribute
  // no mapping. So the decoded source-line set must be exactly {0, 1, 2}. A map
  // that recorded positions against the transformed file, collapsed every
  // mapping onto one line, or was off by the 50 injected lines would still pass
  // the presence checks above but fail here.
  segments := parseMappings(parsed.Mappings)
  if len(segments) == 0 {
    t.Fatalf("decoded no source mappings from: %q", parsed.Mappings)
  }
  seen := map[int]bool{}
  for _, s := range segments {
    if s.srcLine < 0 || s.srcLine > 2 {
      t.Fatalf("mapping points at source line %d, but the authored source has only lines 0-2", s.srcLine)
    }
    seen[s.srcLine] = true
  }
  for line := 0; line <= 2; line++ {
    if !seen[line] {
      t.Fatalf("no mapping resolves to authored source line %d; got set %v", line, seen)
    }
  }
}

// keysOf returns the keys of a string map for diagnostic messages.
func keysOf(m map[string]string) []string {
  out := make([]string, 0, len(m))
  for k := range m {
    out = append(out, k)
  }
  return out
}
