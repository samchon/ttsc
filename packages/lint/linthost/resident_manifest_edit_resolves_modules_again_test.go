package linthost

import (
  "path/filepath"
  "testing"
)

// TestResidentManifestEditResolvesModulesAgain verifies that the editor's warm
// Program resolves its modules and options again after an edit of a file that
// decides them, also when an import made that file one of its sources.
//
// An in-place update replaces one file and keeps every resolution, so a changed
// `types` entry or compiler option reached no other file until an unrelated
// edit moved the imports.
//
//  1. Load a project that imports a package manifest, its extended config and a
//     data document as JSON modules.
//  2. Edit the data document and save the manifest unchanged. The Program stays.
//  3. Point the manifest at another declaration file, on disk and then in an
//     unsaved buffer, and discard the buffer. Each Program follows the text.
//  4. Change an option of the extended config, and add a manifest that a rule
//     also declares as its input. Both load the Program again.
//
// @evidence contracts/testing.md#behavioral-verification The resident LSP cache receives the paths and buffers a request carries, and the next acquired Program is asked for its sources and options.
// @evidence contracts/testing.md#independent-expectations The manifest text names one of two authored declaration files, and the config text states the option, so TypeScript's documented resolution decides what each Program holds.
// @evidence contracts/testing.md#distinguishing-cases A data document and an unchanged manifest keep the Program pointer; the same manifest with another text, saved or unsaved, an extended config and a declared manifest replace it.
// @evidence contracts/testing.md#execution-ownership Uses the resident caches in the package test process over one temporary project; no editor or daemon starts.
func TestResidentManifestEditResolvesModulesAgain(t *testing.T) {
  root := t.TempDir()
  config := func(strict string) string {
    return `{"compilerOptions":{"skipDefaultLibCheck":true,"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","resolveJsonModule":true,"types":[],"strict":` + strict + "}}\n"
  }
  manifest := func(types string) string {
    return `{"name":"dep","types":"./` + types + "\"}\n"
  }
  base := filepath.Join(root, "base.json")
  dep := filepath.Join(root, "dep", "package.json")
  one := filepath.Join(root, "dep", "one.d.ts")
  two := filepath.Join(root, "dep", "two.d.ts")
  data := filepath.Join(root, "src", "data.json")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"extends":"./base.json","files":["src/main.ts"]}`)
  writeFile(t, base, config("false"))
  writeFile(t, dep, manifest("one.d.ts"))
  writeFile(t, one, "export declare const dep: 1;\n")
  writeFile(t, two, "export declare const dep: 2;\n")
  writeFile(t, data, "{\"value\":1}\n")
  writeFile(t, filepath.Join(root, "src", "main.ts"), `import base from "../base.json";
import { dep } from "../dep";
import manifest from "../dep/package.json";
import data from "./data.json";
export const all = [base, dep, manifest, data];
`)

  installResidentEditor(t)
  opts := &lspCommandOptions{cwd: root, tsconfig: filepath.Join(root, "tsconfig.json")}
  acquire := func() *program {
    t.Helper()
    prog, diags, _, err := residentPrograms.acquire(opts, false)
    if err != nil || prog == nil || len(diags) != 0 {
      t.Fatalf("acquire: program=%v diagnostics=%v error=%v", prog != nil, diags, err)
    }
    return prog
  }
  resolves := func(step, to, from string) {
    t.Helper()
    prog := acquire()
    if prog.sourceFileByPath(to) == nil || prog.sourceFileByPath(from) != nil {
      t.Fatalf("%s: the Program holds one.d.ts=%t two.d.ts=%t, want only %s", step, prog.sourceFileByPath(one) != nil, prog.sourceFileByPath(two) != nil, filepath.Base(to))
    }
  }

  resolves("the first load", one, two)
  warm := acquire()
  for _, imported := range []string{base, dep, data} {
    if warm.sourceFileByPath(imported) == nil {
      t.Fatalf("%s is no source of the Program", imported)
    }
  }

  const edited = "{\"value\":2}\n"
  writeFile(t, data, edited)
  residentPrograms.applyChanges([]string{data, dep}, nil)
  if kept := acquire(); kept != warm || kept.sourceFileByPath(data).Text() != edited {
    t.Fatalf("a data edit beside an unchanged manifest: kept=%t text=%q", kept == warm, kept.sourceFileByPath(data).Text())
  }

  writeFile(t, dep, manifest("two.d.ts"))
  residentPrograms.applyChanges([]string{dep}, nil)
  resolves("a saved manifest", two, one)
  editorLint.syncOverlays([]serveOverlay{{URI: lintTestFileURI(t, dep), Text: manifest("one.d.ts")}})
  resolves("an unsaved manifest", one, two)
  editorLint.syncOverlays(nil)
  resolves("a discarded buffer", two, one)

  writeFile(t, base, config("true"))
  residentPrograms.applyChanges([]string{base}, nil)
  strict := acquire()
  if !strict.tsProgram.Options().Strict.IsTrue() {
    t.Fatal("the Program kept the option the extended config no longer sets")
  }
  added := filepath.Join(root, "src", "package.json")
  writeFile(t, added, "{\"type\":\"module\"}\n")
  residentPrograms.applyChanges([]string{added}, map[string]struct{}{canonicalProjectPath("", realProjectPath(added)): {}})
  if acquire() == strict {
    t.Fatal("a manifest that a rule also declares kept the Program")
  }
}
