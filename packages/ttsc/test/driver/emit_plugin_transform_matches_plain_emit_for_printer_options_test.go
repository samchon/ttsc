package driver_test

import (
  "cmp"
  "path"
  "slices"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// artifactWitness is what one emitted artifact must hold under an option set.
type artifactWitness struct {
  // prefix is what the artifact begins with. A byte order mark anywhere else
  // is not one.
  prefix string
  want   []string
  deny   []string
}

// printerOptionCase is one compiler-option set with the observable properties
// it owes on both emit lanes.
type printerOptionCase struct {
  name string
  // options is spliced into the fixture tsconfig's `compilerOptions`.
  options string
  // member is the project's only file, index.ts when empty.
  member string
  // source is the member's text, printerOptionSource when empty.
  source string
  files  map[string]artifactWitness
  // denyFiles are artifacts the option set must not produce.
  denyFiles []string
}

const (
  printerOptionSource    = "// TTSC_PRINTER_OPTIONS_COMMENT\nexport const million = 1_000_000;\n"
  printerOptionDecorator = `function seal(target: Function): void {
  Object.seal(target);
}

@seal
export class Widget {
  public size: number = 7;
}
`
  printerOptionJsx        = "declare const h: any, F: any;\nexport const view = <><b>x</b></>;\n"
  sourceMappingURLComment = "//# sourceMappingURL="
)

// TestEmitPluginTransformMatchesPlainEmitForPrinterOptions Verifies the lane
// that runs plugin transforms prints what the compiler's own emitter prints.
//
// `Program.Emit` takes no transform, so EmitWithPluginTransformers assembles the
// JavaScript itself. An option it forgets to forward is ignored in silence, and
// only for projects with a transform. An editor that relocates the map trailer
// also reads its offset from the write callback, on either lane.
//
//  1. Emit each option set through the compiler, then through an identity
//     transform, which alone selects the assembled lane.
//  2. Require the literal witnesses of the option in the assembled output.
//  3. Require the same artifacts with the same bytes on both lanes.
//  4. Require the callback data of every artifact to describe its own text.
//
// @evidence contracts/testing.md#behavioral-verification EmitAllRaw and EmitWithPluginTransformer write one loaded Program, and every text, artifact name and WriteFileData of both lanes is checked.
// @evidence contracts/testing.md#independent-expectations The witnesses are literals written from the options' documented meaning; the trailer's offset is measured in the written text. The compiler's emitter judges the remaining bytes.
// @evidence contracts/testing.md#distinguishing-cases Options stand beside their absence: comments, helpers, both decorator protocols, two JSX modes, line ends, marks, no map, an external and an inline one. ES2020 and ES2021 meet the numeric separator's threshold, a nested member lies under each source and map root, and a JSON member gets no map.
// @evidence contracts/testing.md#execution-ownership This Go unit loads one small Program per option set in process and captures the writes in memory.
func TestEmitPluginTransformMatchesPlainEmitForPrinterOptions(t *testing.T) {
  runBesideOthers(t)
  const comment = "TTSC_PRINTER_OPTIONS_COMMENT"
  cases := []printerOptionCase{
    {
      name:    "no map",
      options: `"target": "es2020", "newLine": "lf"`,
      files: map[string]artifactWitness{
        "index.js": {want: []string{comment, "1000000"}, deny: []string{"1_000_000", "\r\n", utf8BOM, sourceMappingURLComment}},
      },
      denyFiles: []string{"index.js.map"},
    },
    {
      name:    "an external map of a nested member",
      options: `"target": "es2020", "rootDir": ".", "sourceMap": true`,
      member:  "deep/index.ts",
      files: map[string]artifactWitness{
        "index.js":     {want: []string{comment, "//# sourceMappingURL=index.js.map"}},
        "index.js.map": {want: []string{`"sources":["../../deep/index.ts"]`}, deny: []string{"sourceRoot", "sourcesContent"}},
      },
    },
    {
      // The trailer is written as a comment and is the one that must stay.
      name:    "removed comments",
      options: `"target": "es2020", "sourceMap": true, "removeComments": true`,
      files: map[string]artifactWitness{
        "index.js": {want: []string{"//# sourceMappingURL=index.js.map"}, deny: []string{comment}},
      },
    },
    {
      name:    "a decorator without its helper",
      options: `"target": "es2020", "experimentalDecorators": true, "noEmitHelpers": true`,
      source:  printerOptionDecorator,
      files: map[string]artifactWitness{
        "index.js": {want: []string{"__decorate("}, deny: []string{"var __decorate"}},
      },
    },
    {
      name:    "a decorator with its helper",
      options: `"target": "es2020", "experimentalDecorators": true`,
      source:  printerOptionDecorator,
      files:   map[string]artifactWitness{"index.js": {want: []string{"var __decorate"}}},
    },
    {
      name:    "a standard decorator",
      options: `"target": "es2020"`,
      source:  printerOptionDecorator,
      files: map[string]artifactWitness{
        "index.js": {want: []string{"var __esDecorate", "var __runInitializers"}, deny: []string{"__decorate("}},
      },
    },
    {
      name:    "JSX with its own factory",
      options: `"target": "es2020", "jsx": "react", "jsxFactory": "h", "jsxFragmentFactory": "F"`,
      member:  "view.tsx",
      source:  printerOptionJsx,
      files: map[string]artifactWitness{
        "view.js": {want: []string{"h(F, null", `h("b", null, "x")`}, deny: []string{"jsx-", "createElement"}},
      },
    },
    {
      // The development runtime is imported by the compiler and is told the name
      // of the source.
      name:    "JSX for the development runtime",
      options: `"target": "es2020", "jsx": "react-jsxdev", "jsxImportSource": "kit"`,
      member:  "view.tsx",
      source:  printerOptionJsx,
      files: map[string]artifactWitness{
        "view.js": {want: []string{`require("kit/jsx-dev-runtime")`, `.jsxDEV)("b"`, `view.tsx"`}, deny: []string{"h(", "createElement"}},
      },
    },
    {
      name:    "separators and carriage returns",
      options: `"target": "es2021", "newLine": "crlf", "sourceMap": true`,
      files:   map[string]artifactWitness{"index.js": {want: []string{"1_000_000", "\r\n//# sourceMappingURL="}}},
    },
    {
      name:    "an inline map",
      options: `"target": "es2020", "inlineSourceMap": true`,
      files: map[string]artifactWitness{
        "index.js": {want: []string{"//# sourceMappingURL=data:application/json;base64,"}},
      },
      denyFiles: []string{"index.js.map"},
    },
    {
      name:    "a mark",
      options: `"target": "es2020", "emitBOM": true`,
      files:   map[string]artifactWitness{"index.js": {prefix: utf8BOM, want: []string{comment}}},
    },
    {
      // A mark in the map would break a strict JSON reader.
      name:    "a mark beside an external map",
      options: `"target": "es2020", "sourceMap": true, "emitBOM": true`,
      files: map[string]artifactWitness{
        "index.js":     {prefix: utf8BOM, want: []string{"//# sourceMappingURL=index.js.map"}},
        "index.js.map": {prefix: "{", deny: []string{utf8BOM}},
      },
    },
    {
      name:    "a source root with embedded sources",
      options: `"target": "es2020", "rootDir": ".", "sourceMap": true, "inlineSources": true, "sourceRoot": "https://example.test/src"`,
      member:  "deep/index.ts",
      files: map[string]artifactWitness{
        "index.js.map": {want: []string{`"sourceRoot":"https://example.test/src/"`, `"sources":["deep/index.ts"]`, `"sourcesContent":["// ` + comment}},
      },
    },
    {
      name:    "a relative map root",
      options: `"target": "es2020", "rootDir": ".", "sourceMap": true, "mapRoot": "maps/a b"`,
      member:  "deep/index.ts",
      files: map[string]artifactWitness{
        "index.js":     {want: []string{"//# sourceMappingURL=../../maps/a%20b/deep/index.js.map"}},
        "index.js.map": {want: []string{`"sources":["../../../deep/index.ts"]`}},
      },
    },
    {
      name:    "a map root address",
      options: `"target": "es2020", "rootDir": ".", "sourceMap": true, "mapRoot": "https://example.test/maps"`,
      member:  "deep/index.ts",
      files: map[string]artifactWitness{
        "index.js": {want: []string{"//# sourceMappingURL=https://example.test/maps/deep/index.js.map"}},
      },
    },
    {
      name:      "a JSON member",
      options:   `"target": "es2020", "sourceMap": true, "resolveJsonModule": true`,
      member:    "data.json",
      source:    "{ \"a\": 1 }\n",
      files:     map[string]artifactWitness{"data.json": {want: []string{`"a": 1`}, deny: []string{"sourceMappingURL"}}},
      denyFiles: []string{"data.json.map"},
    },
  }

  for _, testCase := range cases {
    t.Run(testCase.name, func(t *testing.T) {
      t.Parallel()
      root := t.TempDir()
      member := cmp.Or(testCase.member, "index.ts")
      writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "outDir": "bin",
    "strict": true,
    `+testCase.options+`
  },
  "files": ["`+member+`"]
}
`)
      writeProjectFile(t, root, member, cmp.Or(testCase.source, printerOptionSource))
      plain, plugin := emitOnBothLanes(t, root)

      for name, witness := range testCase.files {
        artifact, ok := plugin[name]
        if !ok {
          t.Fatalf("the plugin lane did not emit %s; got %v", name, sortedKeys(plugin))
        }
        if !strings.HasPrefix(artifact.text, witness.prefix) {
          t.Errorf("%s does not begin with %q:\n%q", name, witness.prefix, artifact.text)
        }
        for _, want := range witness.want {
          if !strings.Contains(artifact.text, want) {
            t.Errorf("%s is missing %q:\n%q", name, want, artifact.text)
          }
        }
        for _, deny := range witness.deny {
          if strings.Contains(artifact.text, deny) {
            t.Errorf("%s still holds %q:\n%q", name, deny, artifact.text)
          }
        }
      }
      for _, denied := range testCase.denyFiles {
        if _, present := plugin[denied]; present {
          t.Errorf("the plugin lane emitted %s", denied)
        }
      }
      if got, want := sortedKeys(plugin), sortedKeys(plain); !slices.Equal(got, want) {
        t.Fatalf("the artifact sets differ: plugin lane %v, plain lane %v", got, want)
      }
      for name, artifact := range plain {
        if plugin[name].text != artifact.text {
          t.Errorf("%s differs from the compiler's own\nplain:\n%q\nplugin:\n%q", name, artifact.text, plugin[name].text)
        }
      }
      assertWriteFileData(t, "plain", plain, path.Base(member))
      assertWriteFileData(t, "plugin", plugin, path.Base(member))
    })
  }
}

// assertWriteFileData checks what one lane told its write callback beside each
// text. Every artifact names its source. A script reports where its map trailer
// starts, counted before the byte order mark is prepended, or -1 without one; a
// map reports nothing more.
func assertWriteFileData(t *testing.T, lane string, artifacts map[string]emittedArtifact, source string) {
  t.Helper()
  for name, artifact := range artifacts {
    data := artifact.data
    if data == nil {
      t.Errorf("the %s lane passed no WriteFileData for %s", lane, name)
      continue
    }
    if data.SourceFile == nil || shimtspath.FileBaseName(data.SourceFile.FileName()) != source {
      t.Errorf("the %s lane did not name %s as the source of %s", lane, source, name)
    }
    if len(data.Diagnostics) != 0 || data.BuildInfo != nil || data.SkippedDtsWrite {
      t.Errorf("the %s lane reported more than a clean write for %s: %#v", lane, name, data)
    }
    position := 0
    if !strings.HasSuffix(name, ".map") {
      position = strings.LastIndex(strings.TrimPrefix(artifact.text, utf8BOM), sourceMappingURLComment)
    }
    if data.SourceMapUrlPos != position {
      t.Errorf("the %s lane reported offset %d for %s, want %d", lane, data.SourceMapUrlPos, name, position)
    }
  }
}
