package utility

import (
  "bytes"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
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
//     carrying a compilation-snapshot document. Every request names its own
//     temporary directory in its environment.
//  2. After each request run `transform` once over the same files under the
//     request's environment, with the same starting snapshot document where one
//     is used.
//  3. Require equal status, envelope, standard error and published document,
//     one write of that document, and the host's environment restored after each request; after the first
//     request require an unchanged source and a default library to keep their
//     parsed files, and incremental diagnostics.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler answers each generation; its status, envelope text, framed standard error and published snapshot document are compared with RunTransformWithIO's over the same files and environment.
// @evidence contracts/testing.md#independent-expectations The one-shot command run after each step is the oracle; reuse is observed through the committed Program's own SourceFile pointers, and the environment through os.LookupEnv after the request.
// @evidence contracts/testing.md#distinguishing-cases The type error separates a failing from a passing generation, the moved declaration a reused diagnostic from a recomputed one, the snapshot document a request-scoped variable from inherited state, and the unchanged source and library lending from reparsing.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project; the one-shot oracle runs in the same process, with the request's variables set for its duration.
func TestTransformServeAnswersAsOneShotTransform(t *testing.T) {
  root := t.TempDir()
  libraryfixture.ParseOwn(t, root)
  write := func(name, text string) string {
    t.Helper()
    file := filepath.Join(root, name)
    writeCheckServeFile(t, file, text)
    return file
  }
  write("tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"include":["src"]}`)
  write("src/provider.ts", "export interface Foo {\n  a: number;\n}\n")
  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: 1 };\n")
  other := write("src/other.ts", "export const other = 1;\n")
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
  state := &transformServeState{}
  defer state.close()
  temporary, hadTemporary := os.LookupEnv("TMPDIR")

  step := func(label, document string) {
    t.Helper()
    serveSnapshot, coldSnapshot := "", ""
    if document != "" {
      serveSnapshot = filepath.Join(t.TempDir(), "inputs.json")
      coldSnapshot = filepath.Join(t.TempDir(), "inputs.json")
      writeCheckServeFile(t, serveSnapshot, document)
      writeCheckServeFile(t, coldSnapshot, document)
    }
    // Each invocation names its own temporary directory, which the host's
    // environment carries only while the request runs.
    scratch := t.TempDir()
    environment := map[string]*string{"TMPDIR": &scratch}
    if serveSnapshot != "" {
      environment["TTSC_COMPILATION_SNAPSHOT"] = &serveSnapshot
    }
    request := transformServeRequest{Nonce: "n-" + label, Args: args, Environment: environment}
    response, stderr := askTransformServe(t, state, request)
    if value, ok := os.LookupEnv("TMPDIR"); ok != hadTemporary || value != temporary {
      t.Fatalf("%s: the request environment outlived the request: %q", label, value)
    }
    // The one-shot oracle runs under the same invocation environment.
    variables := map[string]string{"TMPDIR": scratch}
    if coldSnapshot != "" {
      variables["TTSC_COMPILATION_SNAPSHOT"] = coldSnapshot
    }
    oneShot := transformServeOracle(t, root, variables)
    if response.Status != oneShot.Status || response.Stdout != oneShot.Stdout || stderr != oneShot.Stderr {
      t.Fatalf("%s: resident %d %q %q, one-shot %d %q %q", label, response.Status, response.Stdout, stderr, oneShot.Status, oneShot.Stdout, oneShot.Stderr)
    }
    if coldSnapshot != "" {
      served, _ := os.ReadFile(serveSnapshot)
      cold, _ := os.ReadFile(coldSnapshot)
      if string(served) == document || string(served) != string(cold) {
        t.Fatalf("%s: published snapshot %s, one-shot %s", label, served, cold)
      }
    }
    // The document is written once, however many stages answered from it.
    writes := 0
    if document != "" {
      writes = 1
    }
    if response.Telemetry == nil || response.Telemetry.SnapshotWrites != writes {
      t.Fatalf("%s: %+v, want %d snapshot writes", label, response.Telemetry, writes)
    }
  }

  step("initial", "")
  otherFile, library := committedFile(t, state, other), committedLibrary(t, state)

  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: 2 };\n")
  step("edit", "")
  if committedFile(t, state, other) != otherFile || committedLibrary(t, state) != library {
    t.Fatal("the edit parsed an unchanged file again")
  }
  if !state.committed[""].IncrementalDiagnostics() {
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
  if state.committed[""] == nil {
    t.Fatal("the host kept no Program")
  }
  want := filepath.ToSlash(name)
  for _, file := range state.committed[""].TSProgram.SourceFiles() {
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
  if state.committed[""] == nil {
    t.Fatal("the host kept no Program")
  }
  for _, file := range state.committed[""].TSProgram.SourceFiles() {
    if strings.HasSuffix(string(file.FileName()), ".d.ts") &&
      strings.Contains(filepath.Base(string(file.FileName())), "lib.") {
      return file
    }
  }
  t.Fatal("the committed Program has no default library")
  return nil
}

// transformServeOneShot is one `transform` run's status and output.
type transformServeOneShot struct {
  Status int
  Stdout string
  Stderr string
}

// transformServeOracle runs `transform` over root once, as a process started
// with variables added to this process's environment would.
func transformServeOracle(t *testing.T, root string, variables map[string]string) transformServeOneShot {
  t.Helper()
  var result transformServeOneShot
  t.Run("one-shot", func(t *testing.T) {
    for name, value := range variables {
      t.Setenv(name, value)
    }
    var out, errOut bytes.Buffer
    result.Status = RunTransformWithIO([]string{"--cwd", root, "--tsconfig", "tsconfig.json"}, &out, &errOut)
    result.Stdout, result.Stderr = out.String(), errOut.String()
  })
  return result
}
