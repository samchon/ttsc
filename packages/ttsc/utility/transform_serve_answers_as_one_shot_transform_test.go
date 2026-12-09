package utility

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestTransformServeAnswersAsOneShotTransform verifies the resident transform
// host answers every generation exactly as one `transform` run would, while
// reusing the previous generation's parsed files and per-file diagnostics.
//
// The unplugin adapter ran a one-shot `transform` per generation, so every
// edit parsed the project and its default libraries and type-checked every
// file again. The resident host loads a fresh Program per request that takes
// the last Program's unchanged parsed files, and upstream incremental
// diagnostics recheck only affected files. Its status, envelope and standard
// error must still be the one-shot command's.
//
//  1. Answer a project of three sources, then an edit, a type error, its fix,
//     a declaration moved down without changing its signature, and a request
//     carrying a compilation-snapshot document.
//  2. After each request run `transform` once over the same files, with the
//     same starting snapshot document where one is used.
//  3. Require equal status, envelope, standard error and published document;
//     after the first request require an unchanged source and a default
//     library to keep their parsed files, and incremental diagnostics.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler answers each generation; its status, envelope text, framed standard error and published snapshot document are compared with RunTransformWithIO's over the same files.
// @evidence contracts/testing.md#independent-expectations The one-shot command run after each step is the oracle; reuse is observed through the committed Program's own SourceFile pointers.
// @evidence contracts/testing.md#distinguishing-cases The type error separates a failing from a passing generation, the moved declaration a reused diagnostic from a recomputed one, the snapshot document per-request from inherited state, and the unchanged source and library lending from reparsing.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project; the state it builds is closed and no native binary starts.
func TestTransformServeAnswersAsOneShotTransform(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) string {
    t.Helper()
    file := filepath.Join(root, name)
    writeCheckServeFile(t, file, text)
    return file
  }
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"include":["src"]}`)
  write("src/provider.ts", "export interface Foo {\n  a: number;\n}\n")
  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: 1 };\n")
  other := write("src/other.ts", "export const other = 1;\n")
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
  opts, ok := parseHostOptions("transform-serve", args, nil, nil)
  if !ok {
    t.Fatal("transform-serve options rejected")
  }
  opts.incrementalDiagnostics = true
  state := &transformServeState{opts: opts}
  defer state.close()

  step := func(label, document string) {
    t.Helper()
    serveSnapshot, coldSnapshot := "", ""
    if document != "" {
      serveSnapshot = filepath.Join(t.TempDir(), "inputs.json")
      coldSnapshot = filepath.Join(t.TempDir(), "inputs.json")
      writeCheckServeFile(t, serveSnapshot, document)
      writeCheckServeFile(t, coldSnapshot, document)
    }
    var out, errOut bytes.Buffer
    request := transformServeRequest{Nonce: "n-" + label, CompilationSnapshot: serveSnapshot}
    if err := state.answer(request, json.NewEncoder(&out), &errOut); err != nil {
      t.Fatalf("%s: answer: %v", label, err)
    }
    var response transformServeResponse
    if err := json.Unmarshal(out.Bytes(), &response); err != nil || response.Nonce != request.Nonce {
      t.Fatalf("%s: response %q: %v", label, out.String(), err)
    }
    stderr, framed := strings.CutSuffix(errOut.String(), transformServeStderrFrame(request.Nonce))
    if !framed {
      t.Fatalf("%s: standard error is not framed: %q", label, errOut.String())
    }

    if coldSnapshot != "" {
      t.Setenv("TTSC_COMPILATION_SNAPSHOT", coldSnapshot)
    }
    var coldOut, coldErr bytes.Buffer
    status := RunTransformWithIO(args, &coldOut, &coldErr)
    if coldSnapshot != "" {
      os.Unsetenv("TTSC_COMPILATION_SNAPSHOT")
    }
    if response.Status != status || response.Stdout != coldOut.String() || stderr != coldErr.String() {
      t.Fatalf("%s: resident %d %q %q, one-shot %d %q %q", label, response.Status, response.Stdout, stderr, status, coldOut.String(), coldErr.String())
    }
    if coldSnapshot != "" {
      served, _ := os.ReadFile(serveSnapshot)
      cold, _ := os.ReadFile(coldSnapshot)
      if string(served) == document || string(served) != string(cold) {
        t.Fatalf("%s: published snapshot %s, one-shot %s", label, served, cold)
      }
    }
  }

  step("initial", "")
  otherFile, library := committedFile(t, state, other), committedLibrary(t, state)

  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: 2 };\n")
  step("edit", "")
  if committedFile(t, state, other) != otherFile || committedLibrary(t, state) != library {
    t.Fatal("the edit parsed an unchanged file again")
  }
  if !state.committed.IncrementalDiagnostics() {
    t.Fatal("the resident generation left the incremental diagnostic path")
  }

  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\" };\n")
  step("type error", "")
  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: 3 };\n")
  step("fix", "")
  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"b\" };\n")
  step("type error again", "")
  write("src/provider.ts", "\n\n\nexport interface Foo {\n  a: number;\n}\n")
  step("moved declaration", "")
  write("src/other.ts", "export const other = 2;\n")
  step("snapshot", `{"version":1,"id":"transform-serve-test","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
  if committedLibrary(t, state) != library {
    t.Fatal("the snapshot generation parsed a default library again")
  }
}

// committedFile is the committed Program's parsed file for name.
func committedFile(t *testing.T, state *transformServeState, name string) any {
  t.Helper()
  if state.committed == nil {
    t.Fatal("the host kept no Program")
  }
  want := filepath.ToSlash(name)
  for _, file := range state.committed.TSProgram.SourceFiles() {
    if strings.EqualFold(string(file.FileName()), want) {
      return file
    }
  }
  t.Fatalf("the committed Program lacks %s", name)
  return nil
}

// committedLibrary is one default library file of the committed Program.
func committedLibrary(t *testing.T, state *transformServeState) any {
  t.Helper()
  if state.committed == nil {
    t.Fatal("the host kept no Program")
  }
  for _, file := range state.committed.TSProgram.SourceFiles() {
    if strings.HasSuffix(string(file.FileName()), ".d.ts") &&
      strings.Contains(filepath.Base(string(file.FileName())), "lib.") {
      return file
    }
  }
  t.Fatal("the committed Program has no default library")
  return nil
}
