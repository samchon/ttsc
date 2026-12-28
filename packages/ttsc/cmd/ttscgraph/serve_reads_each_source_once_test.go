package main

import (
  "crypto/sha256"
  "encoding/json"
  "io"
  "os"
  "path"
  "path/filepath"
  "strings"
  "sync"
  "testing"
  "time"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeReadsEachSourceOnce verifies one read of a source gives the compiler
// its text and the graph its digest (samchon/ttsc#3795).
//
// The compiler used to read every source for its text, and the graph then read
// each again for the hash of its bytes. The host's read operation serves both,
// so it counts every physical read.
//
//  1. Load a project with a plain source, one with a byte order mark, one in
//     UTF-16 and an installed declaration. Require one read of each and the
//     digests of the authored bytes, from the server and from a dump.
//  2. Restore a stored answer with one read of each source and no Program. Move
//     a config, which refuses the answer before a source is read, and require
//     one read again. Move a source, and require at most the read that refuses
//     the answer and the one that loads.
//  3. Rewrite a source right after the compiler read it. Require a second read,
//     the digest of the new bytes, and the new text in the next answer.
//  4. Remove a source right after the compiler read it. Require no digest and a
//     reload.
//  5. Load with a preamble and add a source. Require that the reload neither
//     reads the declaration again nor adds a second preamble.
//
// @evidence contracts/testing.md#behavioral-verification The real request loop, restore and dump load real projects from disk. The counted operation is the one that reads the files.
// @evidence contracts/testing.md#independent-expectations The issue states one read. The digests are SHA-256 over the bytes the test wrote, and the texts and names are authored.
// @evidence contracts/testing.md#distinguishing-cases Three encodings and a declaration, a server and a dump, a held answer and two refused ones, a rewritten and a removed source, and a preamble are separate stages.
// @evidence contracts/testing.md#execution-ownership Go unit test: compiler sessions run in this process over a temporary project, and the test answers for Git, so no process starts.
func TestServeReadsEachSourceOnce(t *testing.T) {
  root := t.TempDir()
  config := `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"module":"esnext","moduleResolution":"bundler","strict":true},"include":["src"]}`
  wide := []byte{0xff, 0xfe}
  for _, char := range []byte("export class Wide {}\n") {
    wide = append(wide, char, 0)
  }
  authored := map[string][]byte{
    "main.ts":    []byte("import { value } from \"dep\";\nexport class Main { value = value; }\n"),
    "marked.ts":  append([]byte{0xef, 0xbb, 0xbf}, "export class Marked {}\n"...),
    "wide.ts":    wide,
    "index.d.ts": []byte("export declare const value: 1;\n"),
  }
  file := func(name string) string {
    if name == "index.d.ts" {
      return filepath.Join(root, "node_modules", "dep", name)
    }
    return filepath.Join(root, "src", name)
  }
  if err := os.Mkdir(filepath.Join(root, ".git"), 0o755); err != nil {
    t.Fatal(err)
  }
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config)
  writeGraphFile(t, filepath.Join(root, "node_modules", "dep", "package.json"), `{"name":"dep","version":"1.0.0","types":"index.d.ts"}`)
  for name, content := range authored {
    writeGraphFile(t, file(name), string(content))
  }

  // The compiler reads from several goroutines.
  var mutex sync.Mutex
  reads := map[string]int{}
  after := map[string]func(){}
  host := sourceServeHost()
  host.executable = "this build"
  host.read = func(path string) ([]byte, error) {
    content, err := os.ReadFile(path)
    name := filepath.Base(path)
    mutex.Lock()
    defer mutex.Unlock()
    reads[name]++
    if act := after[name]; act != nil {
      delete(after, name)
      act()
    }
    return content, err
  }
  count := func(stage string, least, most int) {
    t.Helper()
    for name := range authored {
      if reads[name] < least || reads[name] > most {
        t.Errorf("%s: %s was read %d times, want %d to %d", stage, name, reads[name], least, most)
      }
    }
  }
  prove := func(stage string, digests map[string]string) {
    t.Helper()
    for name, content := range authored {
      if want := graph.Digest(sha256.Sum256(content)); digests[name] != want {
        t.Errorf("%s: %s has the disk digest %q, want %q", stage, name, digests[name], want)
      }
    }
  }
  digests := func(session *graphSession) map[string]string {
    named := map[string]string{}
    for file, digest := range session.diskDigests {
      named[path.Base(file)] = digest
    }
    return named
  }
  open := func(options driver.LoadProgramOptions, answers *storedAnswers) *graphSession {
    t.Helper()
    clear(reads)
    session, err := openGraphSession(root, "tsconfig.json", nil, nil, host, options, answers)
    if err != nil {
      t.Fatal(err)
    }
    t.Cleanup(func() { _ = session.Close() })
    return session
  }
  request := func(session *graphSession, want string) graph.Dump {
    t.Helper()
    dump, mode, _, err := snapshotGraphState(session)
    if err != nil || dump == nil || mode != want {
      t.Fatalf("answer = dump:%v mode:%q error:%v, want %q", dump != nil, mode, err, want)
    }
    return *dump
  }

  // 1. A first load, and a dump.
  session := open(driver.LoadProgramOptions{}, nil)
  count("a first load", 1, 1)
  prove("a first load", digests(session))

  clear(reads)
  prepared, code := command{stderr: os.Stderr, read: host.read}.prepareDumpCommand([]string{"--cwd", root})
  if prepared == nil {
    t.Fatalf("the dump ended with %d", code)
  }
  defer func() { _ = prepared.program.Close() }()
  count("a dump", 1, 1)
  dumped := map[string]string{}
  for _, source := range prepared.origin.Provenance.Sources {
    dumped[path.Base(source.File)] = source.Disk
  }
  prove("a dump", dumped)

  // 2. A stored answer.
  line, err := json.Marshal(serveRequest{ID: 1, GraphSnapshotVersion: graphSnapshotProtocolVersion, Compact: true})
  if err != nil {
    t.Fatal(err)
  }
  server := command{stdin: strings.NewReader(string(line) + "\n"), stdout: io.Discard, stderr: os.Stderr}
  if code := server.serveSnapshotRequests(root, "tsconfig.json", nil, host, driver.LoadProgramOptions{}, residentmemory.New(func() {}, time.Hour)); code != 0 {
    t.Fatalf("the server exited with %d", code)
  }
  restart := func() *graphSession {
    t.Helper()
    return open(driver.LoadProgramOptions{}, openStoredAnswers(root, "tsconfig.json", nil, host, driver.LoadProgramOptions{}))
  }
  if restart().compiler != nil {
    t.Fatal("the stored answer was not restored")
  }
  count("a held answer", 1, 1)

  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config+"\n")
  if restart().compiler == nil {
    t.Fatal("a moved config restored the answer")
  }
  count("an answer a config refused", 1, 1)
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config)

  authored["main.ts"] = []byte("import { value } from \"dep\";\nexport class Moved { value = value; }\n")
  writeGraphFile(t, file("main.ts"), string(authored["main.ts"]))
  session = restart()
  if session.compiler == nil {
    t.Fatal("a moved source restored the answer")
  }
  count("an answer a source refused", 1, 2)
  prove("an answer a source refused", digests(session))

  // 3. A source that is rewritten during the load.
  raced := []byte("import { value } from \"dep\";\nexport class RacedLonger { value = value; }\n")
  after["main.ts"] = func() { _ = os.WriteFile(file("main.ts"), raced, 0o644) }
  session = open(driver.LoadProgramOptions{}, nil)
  if reads["main.ts"] != 2 {
    t.Errorf("a source rewritten during the load was read %d times", reads["main.ts"])
  }
  authored["main.ts"] = raced
  prove("a rewritten source", digests(session))
  if dump := request(session, serveModeInitial); !hasDumpNode(dump, "Moved") || hasDumpNode(dump, "RacedLonger") {
    t.Error("the first answer is not of the text the compiler read")
  }
  if dump := request(session, serveModeIncremental); hasDumpNode(dump, "Moved") || !hasDumpNode(dump, "RacedLonger") {
    t.Error("the second answer omits what was written during the load")
  }

  // 4. A source that is removed during the load.
  after["wide.ts"] = func() { _ = os.Remove(file("wide.ts")) }
  session = open(driver.LoadProgramOptions{}, nil)
  if digest, ok := digests(session)["wide.ts"]; ok || reads["wide.ts"] != 1 {
    t.Errorf("a removed source was read %d times and has the digest %q", reads["wide.ts"], digest)
  }
  if dump := request(session, serveModeInitial); !hasDumpNode(dump, "Wide") {
    t.Error("the first answer omits a source the compiler read")
  }
  if dump := request(session, serveModeReload); hasDumpNode(dump, "Wide") {
    t.Error("the second answer holds a removed source")
  }
  delete(authored, "wide.ts")

  // 5. A preamble. Settled stamps let the witness prove what it read.
  settle := func(path string) {
    disk := newDiskWitness(root)
    for disk.begin(); !disk.separable(readDiskMetadata(path)); disk.begin() {
    }
  }
  const preamble = "/** preamble */\n"
  settle(file("main.ts"))
  session = open(driver.LoadProgramOptions{SourcePreamble: preamble}, nil)
  count("a load with a preamble", 1, 1)
  prove("a load with a preamble", digests(session))
  request(session, serveModeInitial)
  writeGraphFile(t, file("added.ts"), "export class Added {}\n")
  settle(file("added.ts"))
  clear(reads)
  if dump := request(session, serveModeReload); !hasDumpNode(dump, "Added") {
    t.Error("the reload omits the new source")
  }
  if reads["index.d.ts"] != 0 || reads["added.ts"] != 1 {
    t.Errorf("the reload read %v", reads)
  }
  source := session.compiler.Program().SourceFile(file("main.ts"))
  if source == nil || shimast.SourceFileInputText(source) != preamble+string(raced) {
    t.Error("the reload changed the text of a source with a preamble")
  }
}
