package driver_test

import (
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitIncrementalOutdatesWhatAnEditReaches Verifies an emit that starts from
// stored build information finds and writes again what an edit elsewhere
// outdated, as a build without that information does (samchon/ttsc#2913).
//
// Upstream compares declarations as text and stores no resolution, so its own
// engine keeps a report or an output whose cause lies behind a re-export, in an
// export that stripInternal hides or in a package that appeared.
//
//  1. Build a project and keep its outputs and build information.
//  2. Change a constant behind a re-export, replace the target of a re-export by
//     another file, delete an internal export, or add a package that was missing,
//     with JavaScript alone.
//  3. Build again from the build information. Require the authored reports, and
//     that the kept outputs under the new ones equal those of a build from nothing.
//
// @evidence contracts/testing.md#behavioral-verification Runs driver.LoadProgram and Program.EmitIncremental over a real temporary project and observes the reports and every output.
// @evidence contracts/testing.md#independent-expectations The authored sources determine each report, and a build that is given no build information determines the outputs.
// @evidence contracts/testing.md#distinguishing-cases A moved value, a moved file, a deleted internal export and a changed failure each pass a comparison of declarations and references that upstream alone makes.
// @evidence contracts/testing.md#execution-ownership Owns its temporary project directories and closes each loaded Program in process.
func TestEmitIncrementalOutdatesWhatAnEditReaches(t *testing.T) {
  for _, c := range []struct {
    name string
    // options are further compiler options.
    options string
    // files are the project, and edits what each file holds afterwards. An empty
    // text removes it.
    files, edits  map[string]string
    before, after []int32
  }{
    {
      name: "constant behind a re-export",
      files: map[string]string{
        "src/limit.ts":  "export const limit = 10;\n",
        "src/barrel.ts": "export * from './limit';\n",
        "src/size.ts":   "import { limit } from './barrel';\nexport enum Size { Max = limit }\n",
      },
      edits: map[string]string{"src/limit.ts": "export const limit = 20;\n"},
    },
    {
      name: "target of a re-export",
      files: map[string]string{
        "src/level.ts":  "export const level = 1;\n",
        "src/barrel.ts": "export * from './level';\n",
        "src/user.ts":   "import { level } from './barrel';\nexport enum Size { Max = level }\nexport const read: number = level;\n",
      },
      edits: map[string]string{
        "src/level.ts":       "",
        "src/level/index.ts": "export const level = 'a';\n",
      },
      after: []int32{2322},
    },
    {
      name:    "internal export that no declaration shows",
      options: `,"declaration":true,"stripInternal":true`,
      files: map[string]string{
        "src/source.ts": "/** @internal */\nexport const secret = 1;\nexport const shown = 1;\n",
        "src/user.ts":   "import { secret } from './source';\nexport const use: number = secret;\n",
      },
      edits: map[string]string{"src/source.ts": "export const shown = 1;\n"},
      after: []int32{2305},
    },
    {
      name:  "package without declarations",
      files: map[string]string{"src/user.ts": "import * as absent from 'absent';\nexport const got = absent;\n"},
      edits: map[string]string{
        "node_modules/absent/package.json": `{"name":"absent","version":"1.0.0","main":"index.js"}`,
        "node_modules/absent/index.js":     "exports.value = 1;\n",
      },
      before: []int32{2307},
      after:  []int32{7016},
    },
  } {
    root := t.TempDir()
    outDir := filepath.Join(root, "dist")
    build := func(step string, record []byte) (outputs map[string]string, next []byte, codes []int32) {
      t.Helper()
      prog, parseDiags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{
        ForceEmit:     true,
        LinkedPlugins: linkedPlugins(),
        TsgoArgs: []string{
          "--incremental", "true",
          "--outDir", outDir,
          "--tsBuildInfoFile", filepath.Join(outDir, ".ttsc.tsbuildinfo"),
        },
      })
      if err != nil || len(parseDiags) != 0 || prog == nil {
        t.Fatalf("%s, %s: load: err=%v diags=%v", c.name, step, err, parseDiags)
      }
      defer prog.Close()
      outputs = map[string]string{}
      _, diags, _, err := prog.EmitIncremental(record, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
        if strings.HasSuffix(string(file), ".tsbuildinfo") {
          next = []byte(text)
        } else {
          outputs[string(file)] = text
        }
        return nil
      })
      if err != nil {
        t.Fatalf("%s, %s: %v", c.name, step, err)
      }
      for _, diag := range diags {
        codes = append(codes, diag.Code)
      }
      return outputs, next, codes
    }

    writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"es2022","module":"commonjs","rootDir":"src","types":[]`+c.options+`},"include":["src"]}`)
    for name, text := range c.files {
      writeProjectFile(t, root, name, text)
    }
    kept, record, codes := build("first", nil)
    if !slices.Equal(codes, c.before) || len(record) == 0 {
      t.Fatalf("%s: the first build reports %v and records %d bytes, want %v", c.name, codes, len(record), c.before)
    }
    for name, text := range c.edits {
      if text != "" {
        writeProjectFile(t, root, name, text)
      } else if err := os.Remove(filepath.Join(root, filepath.FromSlash(name))); err != nil {
        t.Fatal(err)
      }
    }
    written, _, codes := build("from the record", record)
    if !slices.Equal(codes, c.after) {
      t.Errorf("%s: the next build reports %v, want %v", c.name, codes, c.after)
    }
    for name, text := range written {
      kept[name] = text
    }
    whole, _, _ := build("from nothing", nil)
    for _, name := range sortedKeys(whole) {
      if kept[name] != whole[name] {
        t.Errorf("%s: %s holds %q, want %q", c.name, name, kept[name], whole[name])
      }
    }
  }
}
