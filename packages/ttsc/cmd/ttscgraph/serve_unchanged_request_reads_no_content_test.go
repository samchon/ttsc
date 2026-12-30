package main

import (
  "crypto/sha256"
  "os"
  "path/filepath"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeUnchangedRequestReadsNoContent verifies an unchanged request proves
// every source, config and auxiliary file by its metadata, and that each kind
// of change still reaches the content (samchon/ttsc#1975).
//
// Every request used to read and hash the whole program again, and an edit paid
// it twice. The witness's read operation counts what one request opens.
//
//  1. Load a project with an installed declaration and earn every witness.
//  2. Request again and expect no read. An edit should need one read, while
//     a rewrite during that read must be observed and applied on the next request.
//  3. Rewrite the declaration with the same size and modification time, and
//     expect it to be read and reported.
//  4. Create a source and expect a reload that reads no other one, for the
//     compiler or for a hash. The Program lends every other source to its
//     successor, so their recorded hashes stand.
//
// @evidence contracts/testing.md#behavioral-verification The actual graph session answers requests over a real project; only its read operation is wrapped, and it still reads the real files.
// @evidence contracts/testing.md#independent-expectations Zero reads for an unchanged project, one for a stable edited source or a new one, and the authored response modes follow from the issue. The invalidation and disk digests distinguish the original overlay from a second physical edit during the read.
// @evidence contracts/testing.md#distinguishing-cases An unchanged request, a stable edit, a racing edit, a rewrite that keeps size and modification time and a created source are separate phases.
// @evidence contracts/testing.md#execution-ownership Go unit test: a compiler session runs in process over a temporary project; no native product binary is built or started.
func TestServeUnchangedRequestReadsNoContent(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) string {
    path := filepath.Join(root, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return path
  }
  write("tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"module":"esnext","moduleResolution":"bundler","strict":true},"include":["src"]}`)
  entry := write("src/main.ts", "import { value } from \"dep\";\nexport const result = value;\n")
  write("src/other.ts", "export const other = 1;\n")
  declaration := write("node_modules/dep/index.d.ts", "export declare const value: 1;\n")
  manifest := write("node_modules/dep/package.json", `{"name":"dep","version":"1.0.0","types":"index.d.ts"}`)

  compiler, diagnostics, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || compiler == nil {
    t.Fatalf("session: %v %v", err, diagnostics)
  }
  disk := newDiskWitness(root)
  reads := map[string]int{}
  var mutex sync.Mutex
  var rewriteAfterRead string
  disk.read = func(path string) ([]byte, error) {
    // Reads can run concurrently; the counts and the one pending rewrite share
    // the mutex, so only the first read of main.ts takes the rewrite.
    mutex.Lock()
    // The compiler spells an installed file by its real path.
    reads[filepath.Base(path)]++
    rewrite := ""
    if filepath.Base(path) == "main.ts" {
      rewrite, rewriteAfterRead = rewriteAfterRead, ""
    }
    mutex.Unlock()
    content, err := os.ReadFile(path)
    if err == nil && rewrite != "" {
      err = os.WriteFile(path, []byte(rewrite), 0o644)
    }
    return content, err
  }
  session := &graphSession{cwd: root, tsconfig: "tsconfig.json", compiler: compiler, disk: disk}
  defer session.Close()
  // A stamp inside the reference's own tick cannot stand for content yet, so
  // wait until the clock has left the file written last.
  settle := func(path string) {
    for disk.begin(); !disk.separable(readDiskMetadata(path)); disk.begin() {
    }
  }
  settle(manifest)
  if err := session.captureState(); err != nil {
    t.Fatal(err)
  }
  request := func(mode string) {
    t.Helper()
    clear(reads)
    _, actual, _, err := session.prepareDumpSnapshot()
    if err != nil {
      t.Fatal(err)
    }
    if actual != mode {
      t.Fatalf("mode = %s, want %s", actual, mode)
    }
  }
  complete := func(mode string) {
    t.Helper()
    clear(reads)
    prepared, actual, _, err := session.prepareDumpSnapshot()
    if err != nil || actual != mode {
      t.Fatalf("mode = %s, want %s (%v)", actual, mode, err)
    }
    if _, err := prepared.publish(nil); err != nil {
      t.Fatal(err)
    }
  }
  complete(serveModeInitial)

  for range 2 {
    request(serveModeUnchanged)
    if len(reads) != 0 {
      t.Fatalf("an unchanged request read %v", reads)
    }
  }

  if err := os.WriteFile(entry, []byte("import { value } from \"dep\";\nexport const result = value + 1;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  settle(entry)
  complete(serveModeIncremental)
  if len(reads) != 1 || reads[filepath.Base(entry)] != 1 {
    t.Fatalf("one edited source read %v", reads)
  }

  first := "import { value } from \"dep\";\nexport const result = value + 2;\n"
  second := "import { value } from \"dep\";\nexport const result = value + 300;\n"
  if err := os.WriteFile(entry, []byte(first), 0o644); err != nil {
    t.Fatal(err)
  }
  settle(entry)
  mutex.Lock()
  rewriteAfterRead = second
  mutex.Unlock()
  complete(serveModeIncremental)
  source := compiler.Program().SourceFile(entry)
  if source == nil || shimast.SourceFileInputText(source) != first {
    t.Fatal("the first edited overlay was not retained through capture")
  }
  if reads[filepath.Base(entry)] != 2 {
    t.Fatalf("a racing source must be rechecked during capture: %v", reads)
  }
  secondHash := sha256.Sum256([]byte(second))
  name := string(source.FileName())
  if session.diskDigests[name] != graph.Digest(secondHash) || session.sourceHashes[name] == secondHash {
    t.Fatal("the raced source overstated the initial overlay's disk proof")
  }
  settle(entry)
  complete(serveModeIncremental)
  source = compiler.Program().SourceFile(entry)
  if source == nil || shimast.SourceFileInputText(source) != second {
    t.Fatal("the next snapshot did not apply the second edit")
  }
  request(serveModeUnchanged)
  if len(reads) != 0 {
    t.Fatalf("the request after the raced edit converged read %v", reads)
  }

  // A same-size rewrite that restores the modification time still moves the
  // change time, which an ordinary process cannot restore.
  info, err := os.Stat(declaration)
  if err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(declaration, []byte("export declare const value: 2;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.Chtimes(declaration, info.ModTime(), info.ModTime()); err != nil {
    t.Fatal(err)
  }
  settle(declaration)
  complete(serveModeRebuild)
  if reads[filepath.Base(declaration)] == 0 {
    t.Fatal("a rewritten declaration was not read")
  }
  request(serveModeUnchanged)
  if len(reads) != 0 {
    t.Fatalf("the request after a rebuild read %v", reads)
  }

  settle(write("src/added.ts", "export const added = 1;\n"))
  complete(serveModeReload)
  // The compiler parses its configuration and the manifest again.
  if reads["added.ts"] != 1 || reads["main.ts"] != 0 || reads["other.ts"] != 0 || reads["index.d.ts"] != 0 {
    t.Fatalf("a reload for one new source read %v", reads)
  }
}
