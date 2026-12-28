package driver

import (
  "strings"
  "testing"
)

// TestSourceMapCorrectorRefusesUnreadableMaps verifies each map the corrector
// cannot read fails its write, because a map published uncorrected points every
// breakpoint past the plugin's preamble.
//
//  1. Load a project with a source preamble, once for each option that makes the
//     compiler write a map.
//  2. Correct an output of no source, a text that is no map, a map without the
//     fields it needs, one with a broken segment and an inline trailer that is no
//     base64 or no map.
//  3. Require each reason, and every other output unchanged.
//
// @evidence contracts/testing.md#behavioral-verification The production corrector of a loaded Program receives authored outputs.
// @evidence contracts/testing.md#independent-expectations The source map format decides which text is a map; the reasons are the literal messages of the write that fails.
// @evidence contracts/testing.md#distinguishing-cases Each refused text differs in one fact from one that passes: the output's name, the JSON, one field, one segment, the trailer's encoding.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one project in memory for each option. It emits nothing.
func TestSourceMapCorrectorRefusesUnreadableMaps(t *testing.T) {
  t.Parallel()
  const (
    trailer  = "f();\n//# sourceMappingURL=data:application/json;base64,"
    unknown  = "driver: source map output has no compiler source directory: "
    invalid  = "driver: invalid source map in "
    encoding = "driver: invalid inline source map in "
  )
  // An empty reason lets the text pass unchanged.
  type row struct{ output, text, reason string }
  for option, rows := range map[string][]row{
    "sourceMap": {
      {"one.js.map", "{", invalid},
      {"one.js.map", `{"mappings":""}`, invalid},
      {"one.js.map", `{"sources":["../src/one.ts"]}`, invalid},
      {"one.js.map", `{"sources":["../src/one.ts"],"mappings":"AA"}`, invalid},
      {"one.js.map", `{"sources":["other.ts"],"mappings":"AA"}`, ""},
      {"one.js.map", `{"sources":["https://example.com/one.ts?raw"],"mappings":"AA"}`, ""},
      {"one.js.map", `{"mappings":"","sources":["../src/one.ts"],"sourcesContent":{}}`, invalid},
      // The first segment names a second source, which the map does not list.
      {"one.js.map", `{"mappings":"ACAA","sources":["../src/one.ts"]}`, ""},
      {"stranger.js.map", "{}", unknown},
      {"one.js", trailer + "!", ""},
      // A source without content keeps none.
      {"one.js.map", `{"mappings":"","sources":["../src/one.ts"],"sourcesContent":[null]}`, ""},
    },
    "declarationMap": {
      {"one.d.ts.map", "{", invalid},
    },
    "inlineSourceMap": {
      {"one.js", trailer + "!", encoding},
      {"one.js", trailer + "e30=", invalid},
      {"one.js", "f();\n", ""},
      {"stranger.js", "f();\n", unknown},
      {"stranger.txt", trailer + "!", ""},
    },
  } {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"`+option+`":true,"declaration":true,"rootDir":"src","outDir":"dist","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/one.ts"]}`)
    write("src/one.ts", "export {};\n")
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{}, SourcePreamble: "// banner\n"})
    if err != nil || program == nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", diagnostics, err)
    }
    correct := program.NewSourceMapCorrector()
    for _, row := range rows {
      name := root + "/dist/" + row.output
      text, err := correct(name, row.text)
      switch {
      case row.reason == "":
        if err != nil || text != row.text {
          t.Errorf("%s: %s %q became %q, %v", option, row.output, row.text, text, err)
        }
      case err == nil || !strings.HasPrefix(err.Error(), row.reason+name):
        t.Errorf("%s: %s %q answered %v, want %q", option, row.output, row.text, err, row.reason+name)
      }
    }
    if err := program.Close(); err != nil {
      t.Fatal(err)
    }
  }
}
