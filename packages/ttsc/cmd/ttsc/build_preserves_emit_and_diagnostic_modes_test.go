package main

import (
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestBuildPreservesEmitAndDiagnosticModes verifies native build decisions and
// output ownership on the shared compiler corpus's independent input modes.
//
// 1. Prepare one project source and the selected config for each build.
// 2. Call the native build directly with ordinary, declaration and check modes.
// 3. Assert emitted artifact and provenance sets, then require failures to publish neither.
//
// @evidence contracts/testing.md#behavioral-verification The actual native build parses forwarded options, loads and checks real TypeScript, drives normal output and provenance writers and returns its status. The successful profiles require exact emitted and admitted artifact sets. Failed check or configuration profiles must leave both absent.
// @evidence contracts/testing.md#independent-expectations Authored numeric and nullable expressions, declaration settings and output directories prescribe output and failure. Expected filenames, status and CommonJS symbol are literals independent of the producer manifest.
// @evidence contracts/testing.md#distinguishing-cases Ordinary JS/declarations/maps, lowercase forwarded outDir and disabled declarations, declaration-only and analysis-only exercise distinct branches. A strictness flag's false and true values admit or reject identical nullable source. The same type error is emitted without the check, reported when a later flag restores it, and a syntax error is reported either way. Separate source and option failures exercise syntax and removed AMD/outFile.
// @evidence contracts/testing.md#execution-ownership This Go unit calls native runBuild on isolated filesystem inputs. No subprocess, installed consumer or native build is needed. Public launch transport, listing/timing text and execution of output stay with boundary owners.
func TestBuildPreservesEmitAndDiagnosticModes(t *testing.T) {
  const mainSource = "export const value: number = 5;\n"
  const nullableSource = "export const value = (input: string | null) => input.length;\n"
  const mistypedSource = "export const value: string = 5;\n"
  const config = `{"compilerOptions":{"lib":["es5"],"declaration":true,"sourceMap":true,"outDir":"dist","types":[]},"files":["main.ts"]}`
  const declarationConfig = `{"extends":"./ordinary.json","compilerOptions":{"emitDeclarationOnly":true}}`
  const checkConfig = `{"extends":"./ordinary.json","compilerOptions":{"noEmit":true}}`
  cases := []struct {
    name   string
    config string
    source string
    args   []string
    flags  []string
    status int
    files  []string
  }{
    {"ordinary", config, mainSource, nil, []string{"--TARGET", "es2020", "--module", "esnext", "--module", "commonjs"}, 0, []string{"dist/main.d.ts", "dist/main.js", "dist/main.js.map"}},
    {"lowercase outdir and declaration disabled", config, mainSource, []string{"--singleThreaded"}, []string{"--target", "es2020", "--module", "commonjs", "--outdir", "products", "--declaration", "false"}, 0, []string{"products/main.js", "products/main.js.map"}},
    {"declaration only", declarationConfig, mainSource, nil, nil, 0, []string{"dist/main.d.ts"}},
    {"configured no emit", checkConfig, mainSource, nil, nil, 0, nil},
    {"explicit no emit", config, mainSource, []string{"--noEmit"}, nil, 0, nil},
    {"explicit emit clears configured no emit", checkConfig, mainSource, []string{"--emit"}, []string{"--module", "commonjs"}, 0, []string{"dist/main.d.ts", "dist/main.js", "dist/main.js.map"}},
    {"disabled forwarded strictness admits nullable access", config, nullableSource, nil, []string{"--module", "commonjs", "--strictNullChecks", "false"}, 0, []string{"dist/main.d.ts", "dist/main.js", "dist/main.js.map"}},
    {"enabled forwarded strictness rejects nullable access", config, nullableSource, nil, []string{"--strictNullChecks", "true"}, 2, nil},
    {"syntax diagnostics prevent emit", config, "export const broken = ;\n", nil, nil, 2, nil},
    {"skipped check emits a type error", config, mistypedSource, nil, []string{"--noCheck", "--module", "commonjs"}, 0, []string{"dist/main.d.ts", "dist/main.js", "dist/main.js.map"}},
    {"later option restores the check", config, mistypedSource, nil, []string{"--noCheck", "--noCheck", "false"}, 2, nil},
    {"skipped check still reports syntax", config, "export const broken = ;\n", nil, []string{"--noCheck"}, 2, nil},
    {"removed AMD and outFile", config, mainSource, nil, []string{"--module", "amd", "--outFile", "dist/bundle.js"}, 2, nil},
  }
  for _, row := range cases {
    t.Run(row.name, func(t *testing.T) {
      root := t.TempDir()
      writeCommandProjectFile(t, root, "ordinary.json", config)
      writeCommandProjectFile(t, root, "tsconfig.json", row.config)
      writeCommandProjectFile(t, root, "main.ts", row.source)
      manifest, provenance := filepath.Join(root, "manifest.json"), filepath.Join(root, "provenance.json")
      forwarded, err := json.Marshal(row.flags)
      if err != nil {
        t.Fatal(err)
      }
      if row.flags == nil {
        forwarded = []byte("[]")
      }
      args := []string{"--cwd", root, "--manifest", manifest, "--emit-provenance-json", provenance, "--tsgo-args=" + string(forwarded)}
      status, _, report := captureCommand(t, func(c command) int { return c.runBuild(append(args, row.args...)) })
      if status != row.status {
        t.Fatalf("build status = %d, want %d: %s", status, row.status, report)
      }
      for _, filename := range []string{"dist/main.js", "dist/main.js.map", "dist/main.d.ts", "products/main.js", "products/main.js.map", "products/main.d.ts", "dist/bundle.js", "main.js"} {
        content, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(filename)))
        if !slices.Contains(row.files, filename) {
          if !errors.Is(err, os.ErrNotExist) {
            t.Errorf("unowned output %s: %v", filename, err)
          }
          continue
        }
        if err != nil {
          t.Errorf("read owned output %s: %v", filename, err)
        } else if strings.HasSuffix(filename, ".js") {
          binding := "exports.value = 5"
          if row.source == nullableSource {
            binding = "input.length"
          }
          if !strings.Contains(string(content), binding) {
            t.Errorf("forwarded module or authored value lost: %s", content)
          }
        }
      }
      if len(row.files) == 0 {
        if _, err := os.Stat(manifest); !errors.Is(err, os.ErrNotExist) {
          t.Errorf("non-emitting request published a manifest: %v", err)
        }
        if row.status != 0 {
          if _, err := os.Stat(provenance); !errors.Is(err, os.ErrNotExist) {
            t.Errorf("failed request published provenance: %v", err)
          }
          return
        }
      } else {
        var paths []string
        readBuildModeArtifact(t, manifest, &paths)
        got := make([]string, 0, len(paths))
        for _, file := range paths {
          relative, err := filepath.Rel(root, file)
          if err != nil {
            t.Fatal(err)
          }
          got = append(got, filepath.ToSlash(relative))
        }
        slices.Sort(got)
        if !slices.Equal(got, row.files) {
          t.Errorf("manifest outputs = %v, want %v", got, row.files)
        }
      }
      var proof map[string][]string
      readBuildModeArtifact(t, provenance, &proof)
      if len(row.files) == 0 {
        if len(proof) != 0 {
          t.Errorf("analysis-only request claimed output ownership: %v", proof)
        }
        return
      }
      source, err := filepath.EvalSymlinks(filepath.Join(root, "main.ts"))
      if err != nil {
        t.Fatal(err)
      }
      want := map[string][]string{}
      for _, filename := range row.files {
        if strings.HasSuffix(filename, ".js") {
          want[filepath.Join(root, filepath.FromSlash(filename))] = []string{source}
        }
      }
      if len(proof) != len(want) {
        t.Errorf("unexpected provenance population: %v", proof)
      }
      for output, owners := range want {
        if !slices.Equal(proof[output], owners) {
          t.Errorf("JS output %s lost its authored source: %v", output, proof)
        }
      }
    })
  }
}

func readBuildModeArtifact(t *testing.T, file string, target any) {
  t.Helper()
  data, err := os.ReadFile(file)
  if err != nil {
    t.Fatal(err)
  }
  if err := json.Unmarshal(data, target); err != nil {
    t.Fatal(err)
  }
}
