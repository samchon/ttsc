package ttsc_test

import (
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// utilityPreamble is the line utilityPreamblePlugin writes above every source.
const utilityPreamble = "// utility linked preamble\n"

// utilityPreambleDigest is the content hash the plugin reports for its input.
const utilityPreambleDigest = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// utilityPreamblePlugin writes one comment line and reports one absent input.
type utilityPreamblePlugin struct {
  input string
}

func (plugin utilityPreamblePlugin) SourcePreamble(ctx driver.PluginContext) (string, error) {
  ctx.ReportHostInputHash(plugin.input, stringPointer(utilityPreambleDigest))
  ctx.ReportHostInputRealpath(plugin.input, nil)
  return utilityPreamble, nil
}

func stringPointer(value string) *string {
  return &value
}

// specifierRewritePlugin replaces every string literal equal to from in place,
// as @ttsc/paths does with import specifiers.
type specifierRewritePlugin struct {
  from string
  to   string
}

func (p specifierRewritePlugin) ApplyProgram(prog *driver.Program, _ driver.PluginContext) error {
  for _, sf := range prog.SourceFiles() {
    rewriteSpecifierLiterals(sf.AsNode(), p.from, p.to)
  }
  return nil
}

func rewriteSpecifierLiterals(node *shimast.Node, from, to string) {
  if node == nil {
    return
  }
  if node.Kind == shimast.KindStringLiteral && node.Text() == from {
    node.AsStringLiteral().Text = to
    node.Flags |= shimast.NodeFlagsSynthesized
    node.Loc = shimcore.UndefinedTextRange()
  }
  node.ForEachChild(func(child *shimast.Node) bool {
    rewriteSpecifierLiterals(child, from, to)
    return false
  })
}

// utilityOrderedEmitPlugin replaces one numeric literal during the emit and
// counts the sources it was given.
type utilityOrderedEmitPlugin struct {
  from  string
  to    string
  calls *int
}

func (plugin utilityOrderedEmitPlugin) EmitTransform(driver.PluginContext) (driver.PluginTransform, error) {
  return func(context *shimprinter.EmitContext, source *shimast.SourceFile) *shimast.SourceFile {
    (*plugin.calls)++
    var visitor *shimast.NodeVisitor
    visitor = context.NewNodeVisitor(func(node *shimast.Node) *shimast.Node {
      if node != nil && node.Kind == shimast.KindNumericLiteral && node.Text() == plugin.from {
        return context.Factory.NewNumericLiteral(plugin.to, 0)
      }
      return visitor.VisitEachChild(node)
    })
    return visitor.VisitSourceFile(source)
  }, nil
}

// TestUtilityTransformAndBuildDescribeOneProject verifies what the utility host
// answers about one project: its printed TypeScript with the maps, graph and
// plugin inputs beside it, and the JavaScript and declarations it builds.
//
// The two commands take different ways through the host, and a hook that acts
// in one alone, or a position that names the text the host inserted, is seen
// only when both read the same sources.
//
//  1. Transform without a plugin. Require the exact keys, unchanged texts
//     without a map, and the graph.
//  2. Transform with a preamble, an in-place rewrite and two emit hooks.
//     Require the texts, the maps to the authored positions, the plugin's
//     inputs and the graph of the authored text. The emit hooks stay idle.
//  3. Build with the preamble and the emit hooks. Require the preamble in every
//     output, the hooks once per source in their order, and the maps.
//
// @evidence contracts/testing.md#behavioral-verification The transform and build commands run in process over one project. Their envelope, status, streams, written outputs, source maps and hook counts are asserted.
// @evidence contracts/testing.md#independent-expectations Keys, texts, the preamble, the edge, the digest, 200 and the authored position of value are literals of the fixture. Maps are decoded by the test's own reader.
// @evidence contracts/testing.md#distinguishing-cases A source outside the project, an ambient declaration, a type-only import, a hashbang, a repeated entry and a 128 KiB literal differ in key, map or count. Reversed or omitted emit hooks cannot reach 200, and a graph taken after the rewrite loses its edge.
// @evidence contracts/testing.md#execution-ownership The commands receive their plugins and streams as values and run in the test process over a temporary project. No process starts.
func TestUtilityTransformAndBuildDescribeOneProject(t *testing.T) {
  t.Parallel()
  const plain = "export const value = 1;\n"
  root := t.TempDir()
  cwd := filepath.Join(root, "proj")
  big := "export const payload = \"" + strings.Repeat("x", 128*1024) + "\";\n"
  authored := map[string]string{"plain.ts": plain, "script.ts": "#!/usr/bin/env node\n" + plain}
  writeProjectFile(t, cwd, "tsconfig.json", `{
  "compilerOptions": {
    "lib": ["es5"], "skipDefaultLibCheck": true, "strict": true,
    "module": "commonjs", "target": "es2020", "rootDir": "..", "outDir": "bin",
    "declaration": true, "declarationMap": true, "sourceMap": true, "inlineSources": true
  },
  "files": ["main.ts", "main.ts", "types.ts", "ambient.d.ts", "plain.ts", "script.ts", "big.ts", "../ext.ts"]
}
`)
  writeProjectFile(t, root, "ext.ts", "export const ext = 7;\n")
  writeProjectFile(t, cwd, "main.ts", "import type { Shape } from \"./types\";\nexport const shape: Shape = { id: 1 };\n")
  writeProjectFile(t, cwd, "types.ts", "export interface Shape { id: number }\n")
  writeProjectFile(t, cwd, "ambient.d.ts", "declare const AMBIENT: string;\n")
  writeProjectFile(t, cwd, "big.ts", big)
  for name, text := range authored {
    writeProjectFile(t, cwd, name, text)
  }

  type envelope struct {
    utilityTransformResult
    EnvironmentInputs json.RawMessage        `json:"environmentInputs"`
    Graph             *driver.TransformGraph `json:"graph"`
  }
  outside := filepath.ToSlash(filepath.Join(root, "ext.ts"))
  keys := []string{"big.ts", "main.ts", "plain.ts", "script.ts", "types.ts", outside}
  slices.Sort(keys)
  transform := func(manifest string, linked ...any) envelope {
    t.Helper()
    code, out, errOut := runUtility(utilityRunTransform, []string{"--cwd", cwd, "--plugins-json", manifest}, linked...)
    if code != 0 || errOut != "" {
      t.Fatalf("transform: code=%d stderr=%q", code, errOut)
    }
    var result envelope
    if err := json.Unmarshal([]byte(out), &result); err != nil {
      t.Fatal(err)
    }
    if got := slices.Sorted(maps.Keys(result.TypeScript)); !slices.Equal(got, keys) {
      t.Fatalf("keys: got %q, want %q", got, keys)
    }
    if result.EnvironmentInputs != nil {
      t.Errorf("no plugin read the environment: %s", result.EnvironmentInputs)
    }
    if result.Graph == nil {
      t.Fatal("the envelope has no graph")
    }
    if !slices.Contains(result.Graph.Edges["main.ts"], "types.ts") ||
      !slices.Contains(result.Graph.Globals, "ambient.d.ts") ||
      !slices.Contains(result.Graph.Configs, "tsconfig.json") {
      t.Errorf("graph: edges=%v globals=%v configs=%v", result.Graph.Edges, result.Graph.Globals, result.Graph.Configs)
    }
    return result
  }

  bare := transform("[]")
  for key, text := range map[string]string{"plain.ts": plain, "big.ts": big, outside: "export const ext = 7;\n"} {
    if bare.TypeScript[key] != text {
      t.Errorf("%s was not printed as written: %d bytes, want %d", key, len(bare.TypeScript[key]), len(text))
    }
    if _, mapped := bare.SourceMaps[key]; mapped {
      t.Errorf("%s is unchanged and carries a map", key)
    }
  }
  if len(bare.HostInputs) != 0 {
    t.Errorf("host inputs without a plugin: %q", bare.HostInputs)
  }

  first, second := 0, 0
  input := filepath.Join(cwd, "banner.config.cjs")
  preamble := utilityPreamblePlugin{input: input}
  hundred := utilityOrderedEmitPlugin{from: "1", to: "100", calls: &first}
  twoHundred := utilityOrderedEmitPlugin{from: "100", to: "200", calls: &second}
  linked := transform(
    `[{"name":"pre","stage":"transform"},{"name":"rewrite","stage":"transform"},{"name":"first","stage":"transform"},{"name":"second","stage":"transform"}]`,
    preamble, specifierRewritePlugin{from: "./types", to: "./rewritten"}, hundred, twoHundred,
  )
  for key, text := range linked.TypeScript {
    if strings.Count(text, utilityPreamble) != 1 {
      t.Errorf("%s does not hold the preamble once: %.200q", key, text)
    }
  }
  if text := linked.TypeScript["main.ts"]; !strings.Contains(text, `"./rewritten"`) || strings.Contains(text, `"./types"`) {
    t.Errorf("the rewrite is not printed: %q", text)
  }
  if first != 0 || second != 0 {
    t.Errorf("a transform ran the emit hooks: %d, %d", first, second)
  }
  if !slices.Equal(linked.HostInputs, []string{input}) {
    t.Errorf("host inputs: %q", linked.HostInputs)
  }
  if digest := linked.HostInputHashes[input]; digest == nil || *digest != utilityPreambleDigest {
    t.Errorf("host input hashes: %v", linked.HostInputHashes)
  }
  if realpath, known := linked.HostInputRealpaths[input]; !known || realpath != nil {
    t.Errorf("host input realpaths: %v", linked.HostInputRealpaths)
  }
  for name, source := range authored {
    text, mapping := linked.TypeScript[name], linked.SourceMaps[name]
    if mapping.Version != 3 || mapping.File != name || !slices.Equal(mapping.Sources, []string{name}) {
      t.Errorf("%s: map header %d %q %q", name, mapping.Version, mapping.File, mapping.Sources)
    }
    if len(mapping.SourcesContent) != 1 || mapping.SourcesContent[0] == nil || *mapping.SourcesContent[0] != source {
      t.Errorf("%s: the map does not carry the authored text", name)
    }
    requireValueMapping(t, name, text, "value = 1;", mapping.Mappings, source)
  }
  if !strings.HasPrefix(linked.TypeScript["script.ts"], "#!/usr/bin/env node\n") {
    t.Errorf("the hashbang is not first: %q", linked.TypeScript["script.ts"])
  }

  code, out, errOut := runUtility(utilityRunBuild, []string{
    "--cwd", cwd, "--emit",
    "--plugins-json", `[{"name":"pre","stage":"transform"},{"name":"first","stage":"transform"},{"name":"second","stage":"transform"}]`,
  }, preamble, hundred, twoHundred)
  if code != 0 || out != "" || errOut != "" {
    t.Fatalf("build: code=%d stdout=%q stderr=%q", code, out, errOut)
  }
  if first != len(keys) || second != len(keys) {
    t.Errorf("emit hooks ran %d and %d times for %d sources", first, second, len(keys))
  }
  read := func(name string) string {
    t.Helper()
    text, err := os.ReadFile(filepath.Join(cwd, "bin", filepath.FromSlash(name)))
    if err != nil {
      t.Fatal(err)
    }
    return string(text)
  }
  for _, stem := range []string{"proj/big", "proj/main", "proj/plain", "proj/script", "proj/types", "ext"} {
    for _, extension := range []string{".js", ".d.ts"} {
      if text := read(stem + extension); strings.Count(text, utilityPreamble) != 1 {
        t.Errorf("%s%s does not hold the preamble once: %.200q", stem, extension, text)
      }
    }
  }
  for name, source := range authored {
    stem := "proj/" + strings.TrimSuffix(name, ".ts")
    for extension, printed := range map[string]string{".js": "exports.value = 200;", ".d.ts": "value"} {
      var mapping utilitySourceMap
      if err := json.Unmarshal([]byte(read(stem+extension+".map")), &mapping); err != nil {
        t.Fatal(err)
      }
      requireValueMapping(t, stem+extension, read(stem+extension), printed, mapping.Mappings, source)
    }
  }
}

// requireValueMapping requires that the place where text holds printed maps to
// the name in source's `export const value`.
func requireValueMapping(t *testing.T, name, text, printed, mappings, source string) {
  t.Helper()
  position := func(text, part string) (int, int) {
    before, _, found := strings.Cut(text, part)
    if !found {
      t.Fatalf("%s: no %q in %q", name, part, text)
    }
    return strings.Count(before, "\n"), len(before) - strings.LastIndex(before, "\n") - 1
  }
  line, column := position(text, printed)
  sourceLine, sourceColumn := position(source, "value")
  for _, segment := range decodeSourceMapMappings(t, mappings) {
    if segment.GeneratedLine == line && segment.GeneratedColumn == column {
      if segment.Source != 0 || segment.SourceLine != sourceLine || segment.SourceColumn != sourceColumn {
        t.Errorf("%s: %d:%d maps to %+v, want %d:%d", name, line, column, segment, sourceLine, sourceColumn)
      }
      return
    }
  }
  t.Errorf("%s: no mapping at %d:%d in %q", name, line, column, mappings)
}
