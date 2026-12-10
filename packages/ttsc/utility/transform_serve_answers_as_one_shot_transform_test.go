package utility

import (
  "bytes"
  "encoding/json"
  "os"
  "os/exec"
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
//     carrying a compilation-snapshot document. Every request names its own
//     temporary directory in its environment.
//  2. After each request run `transform` once over the same files in a child
//     process whose environment is the request's, with the same starting
//     snapshot document where one is used.
//  3. Require equal status, envelope, standard error and published document,
//     and the host's environment restored after each request; after the first
//     request require an unchanged source and a default library to keep their
//     parsed files, and incremental diagnostics.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler answers each generation; its status, envelope text, framed standard error and published snapshot document are compared with RunTransformWithIO's over the same files and environment.
// @evidence contracts/testing.md#independent-expectations The one-shot command run after each step is the oracle; reuse is observed through the committed Program's own SourceFile pointers, and the environment through os.LookupEnv after the request.
// @evidence contracts/testing.md#distinguishing-cases The type error separates a failing from a passing generation, the moved declaration a reused diagnostic from a recomputed one, the snapshot document a request-scoped variable from inherited state, and the unchanged source and library lending from reparsing.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project; the one-shot oracle runs in the test binary re-executed for this one test, with the request's variables given to the child as inputs, so the test process's own environment is untouched and no native binary is built.
func TestTransformServeAnswersAsOneShotTransform(t *testing.T) {
  if answer := os.Getenv(transformServeOracleAnswer); answer != "" {
    runTransformServeOracle(t, answer)
    return
  }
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
    var out, errOut bytes.Buffer
    request := transformServeRequest{Nonce: "n-" + label, Args: args, Environment: environment}
    if err := state.answer(request, json.NewEncoder(&out), &errOut); err != nil {
      t.Fatalf("%s: answer: %v", label, err)
    }
    var response transformServeResponse
    if err := json.Unmarshal(out.Bytes(), &response); err != nil || response.Nonce != request.Nonce {
      t.Fatalf("%s: response %q: %v", label, out.String(), err)
    }
    if value, ok := os.LookupEnv("TMPDIR"); ok != hadTemporary || value != temporary {
      t.Fatalf("%s: the request environment outlived the request: %q", label, value)
    }
    stderr, framed := strings.CutSuffix(errOut.String(), transformServeStderrFrame(request.Nonce))
    if !framed {
      t.Fatalf("%s: standard error is not framed: %q", label, errOut.String())
    }

    // The one-shot oracle runs under the same invocation environment.
    variables := []string{"TMPDIR=" + scratch}
    if coldSnapshot != "" {
      variables = append(variables, "TTSC_COMPILATION_SNAPSHOT="+coldSnapshot)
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

// transformServeOracleAnswer names, in the re-executed test binary, the file
// that receives the one-shot answer; transformServeOracleRoot names the
// project it transforms.
const (
  transformServeOracleAnswer = "TTSC_TRANSFORM_SERVE_ORACLE_ANSWER"
  transformServeOracleRoot   = "TTSC_TRANSFORM_SERVE_ORACLE_ROOT"
)

// transformServeOneShot is one `transform` run's status and output.
type transformServeOneShot struct {
  Status int
  Stdout string
  Stderr string
}

// transformServeOracle runs `transform` over root once in the test binary
// re-executed with variables added to this process's environment.
func transformServeOracle(t *testing.T, root string, variables []string) transformServeOneShot {
  t.Helper()
  answer := filepath.Join(t.TempDir(), "answer.json")
  command := exec.Command(os.Args[0], "-test.run=^TestTransformServeAnswersAsOneShotTransform$")
  command.Env = append(append(os.Environ(), variables...),
    transformServeOracleAnswer+"="+answer,
    transformServeOracleRoot+"="+root,
  )
  if out, err := command.CombinedOutput(); err != nil {
    t.Fatalf("one-shot oracle failed: %v: %s", err, out)
  }
  text, err := os.ReadFile(answer)
  if err != nil {
    t.Fatalf("one-shot oracle wrote no answer: %v", err)
  }
  var result transformServeOneShot
  if err := json.Unmarshal(text, &result); err != nil {
    t.Fatalf("one-shot oracle answer %q: %v", text, err)
  }
  return result
}

// runTransformServeOracle is the re-executed binary's side: one `transform`
// run under the environment it was started with, written to answer.
func runTransformServeOracle(t *testing.T, answer string) {
  var out, errOut bytes.Buffer
  status := RunTransformWithIO([]string{"--cwd", os.Getenv(transformServeOracleRoot), "--tsconfig", "tsconfig.json"}, &out, &errOut)
  text, err := json.Marshal(transformServeOneShot{Status: status, Stdout: out.String(), Stderr: errOut.String()})
  if err == nil {
    err = os.WriteFile(answer, text, 0o644)
  }
  if err != nil {
    t.Fatal(err)
  }
}
