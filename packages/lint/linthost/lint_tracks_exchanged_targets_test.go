package linthost

import (
  "bytes"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// TestLintTracksExchangedTargets verifies that an unchanged reader follows
// a barrel whose two package imports exchange targets (#3225).
//
//  1. Export a synchronous function through the first name and an async
//     function through the second. Check a caller of the first.
//  2. Exchange only the package mappings and require a floating promise.
//  3. Repeat without changes, then restore the original mapping.
//  4. Also import an excluded script. Remove and restore it, then exchange
//     the two providers again.
//
// @evidence contracts/testing.md#behavioral-verification The resident graph receives programs sharing parsed files. Independent check invocations share only the private incremental directory.
// @evidence contracts/testing.md#independent-expectations The caller ignores a promise only when the first name selects the async provider. The independent source never depends on either.
// @evidence contracts/testing.md#distinguishing-cases The same set of providers occurs in every generation. Changes to an excluded script and a repeated generation leave the barrel and caller alone. Exchanging the providers moves both even with an excluded script present.
// @evidence contracts/testing.md#execution-ownership The test owns both temporary directories, parsed files, programs, graph and buffered output. All checks run in process.
func TestLintTracksExchangedTargets(t *testing.T) {
  root, private := realProjectPath(t.TempDir()), t.TempDir()
  write := func(name, text string) { writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text) }
  write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":true,"noEmit":true,"target":"es2022","module":"esnext","moduleResolution":"bundler","rootDir":"src","types":[]},"include":["src"]}`)
  write("lint.config.json", `{"rules":{"typescript/no-floating-promises":"error"}}`)
  write("src/a.ts", "export function load(): number { return 1; }")
  write("src/b.ts", "export async function load(): Promise<number> { return 1; }")
  const barrel = "export { load as first } from '#left'; export { load as second } from '#right';"
  write("src/barrel.ts", barrel)
  write("src/caller.ts", "import { first } from './barrel'; first();")
  write("src/other.ts", "export const other = 1;")

  files := shimcompiler.NewParsedFileCache()
  var graph residentProgramGraph
  check := func(step, left, right string, moved bool) {
    t.Helper()
    write("package.json", `{"type":"module","imports":{"#left":"./src/`+left+`.ts","#right":"./src/`+right+`.ts"}}`)
    prog, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true, parsedFiles: files})
    if err != nil || len(diagnostics) != 0 || prog == nil {
      t.Fatalf("%s: load: %v, diagnostics: %v", step, err, diagnostics)
    }
    defer prog.close()
    affected := graph.update(programGeneration{program: prog.tsProgram})
    if step != "initial" {
      for _, file := range userFiles(prog.tsProgram) {
        name := filepath.Base(string(file.FileName()))
        want := moved && (name == "barrel.ts" || name == "caller.ts")
        if affected.contains(file) != want {
          t.Errorf("lint missed exchanged targets: %s affected %s = %v, want %v", step, name, !want, want)
        }
      }
    }
    var stdout, stderr bytes.Buffer
    status := checkFixture([]string{
      "--cwd=" + root,
      "--tsconfig=tsconfig.json",
      "--plugins-json=" + lintManifestWithConfig(t, map[string]any{"configFile": "./lint.config.json"}),
      "--check-incremental-dir=" + private,
    }, &stdout, &stderr)
    floating := strings.Contains(stderr.String(), "no-floating-promises") && strings.Contains(stderr.String(), "caller.ts")
    if step == "swapped" && status == 0 {
      t.Error("lint missed exchanged targets in the persisted check")
    }
    if (status != 0) != (left == "b") || floating != (left == "b") {
      t.Errorf("unexpected lint result: %s status=%d, reports=%s", step, status, &stderr)
    }
  }
  check("initial", "a", "b", false)
  check("swapped", "b", "a", true)
  check("unchanged", "b", "a", false)
  check("repaired", "a", "b", true)
  write("script.js", "export {};")
  write("src/barrel.ts", "// @ts-ignore\nimport '../script';\n"+barrel)
  check("mixed", "a", "b", true)
  if err := os.Remove(filepath.Join(root, "script.js")); err != nil {
    t.Fatal(err)
  }
  check("excluded", "a", "b", false)
  write("script.js", "export {};")
  check("restored", "a", "b", false)
  check("mixed swap", "b", "a", true)
}
