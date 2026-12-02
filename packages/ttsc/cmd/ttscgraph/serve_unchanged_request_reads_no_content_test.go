package main

import (
  "fmt"
  "os"
  "path/filepath"
  "sync"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestServeUnchangedRequestReadsNoContent verifies an unchanged request proves
// every source, config and auxiliary file by its metadata, and that each kind
// of change still reaches the content (samchon/ttsc#1975).
//
// Every request used to read and hash the whole program again, and an edit paid
// it twice. The witness's read operation counts what one request opens.
//
//  1. Load a project with an installed declaration and earn every witness.
//  2. Request again and expect no read, then edit one source and expect only
//     that source to be read.
//  3. Rewrite the declaration with the same size and modification time, and
//     expect it to be read and reported.
//  4. Create an absent resolution candidate and expect a reload.
//
// @evidence contracts/testing.md#behavioral-verification The actual graph session answers requests over a real project; only its read operation is wrapped, and it still reads the real files.
// @evidence contracts/testing.md#independent-expectations Zero reads for an unchanged project, one for one edited source, and the authored response modes follow from the issue rather than from recorded output.
// @evidence contracts/testing.md#distinguishing-cases An unchanged request, one edit, a rewrite that keeps size and modification time and a created candidate are separate phases.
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
  write("tsconfig.json", `{"compilerOptions":{"module":"esnext","moduleResolution":"bundler","strict":true},"include":["src"]}`)
  entry := write("src/main.ts", "import { value } from \"dep\";\nexport const result = value;\n")
  write("src/other.ts", "export const other = 1;\n")
  declaration := write("node_modules/dep/index.d.ts", "export declare const value: 1;\n")
  write("node_modules/dep/package.json", `{"name":"dep","version":"1.0.0","types":"index.d.ts"}`)

  compiler, diagnostics, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || compiler == nil {
    t.Fatalf("session: %v %v", err, diagnostics)
  }
  disk := newDiskWitness(root)
  reads := map[string]int{}
  var mutex sync.Mutex
  disk.read = func(path string) ([]byte, error) {
    mutex.Lock()
    // The compiler spells an installed file by its real path.
    reads[filepath.Base(path)]++
    mutex.Unlock()
    return os.ReadFile(path)
  }
  session := &graphSession{cwd: root, tsconfig: "tsconfig.json", compiler: compiler, disk: disk}
  defer session.Close()
  // A stamp inside the reference's own tick cannot stand for content yet.
  settle := func() { time.Sleep(50 * time.Millisecond) }
  settle()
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
  settle()
  complete(serveModeIncremental)
  if len(reads) != 1 {
    t.Fatalf("one edited source read %v", reads)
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
  settle()
  complete(serveModeRebuild)
  if reads[filepath.Base(declaration)] == 0 {
    t.Fatal("a rewritten declaration was not read")
  }
  request(serveModeUnchanged)
  if len(reads) != 0 {
    t.Fatalf("the request after a rebuild read %v", reads)
  }

  write("src/added.ts", fmt.Sprintf("export const added = %d;\n", 1))
  settle()
  complete(serveModeReload)
}

// TestServeAbsentCandidatesShareTheirMissingDirectory verifies a resolution
// candidate below a missing directory costs no metadata call of its own, and
// still appears once its directory does (samchon/ttsc#1975).
//
//  1. Capture three candidates below one missing directory and count metadata
//     calls.
//  2. Create one of them and expect a change.
//
// @evidence contracts/testing.md#behavioral-verification captureDiskStates and diskStatesChanged observe a real missing directory and a real created file.
// @evidence contracts/testing.md#independent-expectations The bound follows from the issue: the directories answer for every candidate below them, so no candidate is asked.
// @evidence contracts/testing.md#distinguishing-cases A missing directory contrasts with one that now holds a candidate.
// @evidence contracts/testing.md#execution-ownership Go unit test: only the metadata operation is wrapped, in this process.
func TestServeAbsentCandidatesShareTheirMissingDirectory(t *testing.T) {
  root := t.TempDir()
  missing := filepath.Join(root, "node_modules", "dep")
  inputs := []auxiliaryInput{}
  for _, name := range []string{"index.ts", "index.tsx", "index.d.ts"} {
    inputs = append(inputs, auxiliaryInput{path: filepath.Join(missing, name)})
  }
  disk := newDiskWitness(root)
  asked := map[string]int{}
  var mutex sync.Mutex
  disk.metadata = func(path string) diskMetadata {
    mutex.Lock()
    asked[path]++
    mutex.Unlock()
    return readDiskMetadata(path)
  }
  disk.begin()
  clear(asked)
  previous := captureDiskStates(disk, inputs)
  for path, count := range asked {
    if filepath.Dir(path) == missing {
      t.Fatalf("the candidate %s was asked %d times", path, count)
    }
  }
  if diskStatesChanged(disk, previous) {
    t.Fatal("missing candidates changed")
  }
  if err := os.MkdirAll(missing, 0o755); err != nil {
    t.Fatal(err)
  }
  if diskStatesChanged(disk, previous) {
    t.Fatal("an empty directory is no candidate")
  }
  if err := os.WriteFile(filepath.Join(missing, "index.d.ts"), []byte("export {};\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if !diskStatesChanged(disk, previous) {
    t.Fatal("a created candidate was not reported")
  }
}
