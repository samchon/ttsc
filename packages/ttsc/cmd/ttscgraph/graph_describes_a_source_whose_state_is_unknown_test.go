package main

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestGraphDescribesASourceWhoseStateIsUnknown verifies a dump and a session
// answer although the system refuses to tell the state of a source that the
// compiler has read.
//
// The checker holds the text, so the graph is complete. Only the evidence of
// the disk is lacking, and a digest in its place would be invented.
//
//  1. Hide the state of one of two sources, and refuse its reading too. Require
//     the dump and the first answer of a session, with a disk digest for the
//     other source alone.
//  2. Ask again and require an unchanged project. Show the source and ask, and
//     require a reload that has its digest.
//  3. Hide the metadata alone, and have the system find the file, nothing and a
//     directory in its place.
//
// @evidence contracts/testing.md#behavioral-verification The evidence of a dump and the answers of a session come from real Programs over a real project.
// @evidence contracts/testing.md#independent-expectations The two sources are authored, and an empty disk digest is the wire's word for no evidence.
// @evidence contracts/testing.md#distinguishing-cases A state that is refused loses the digest alone. A source that is found is read, and one that is missing or a directory keeps a state for the next request.
// @evidence contracts/testing.md#execution-ownership The Programs run in this process over a temporary folder. The refusals replace the witness's own operations, so they need no permission of the host.
func TestGraphDescribesASourceWhoseStateIsUnknown(t *testing.T) {
  root := t.TempDir()
  hidden := filepath.Join(root, "src", "hidden.ts")
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{ "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs" }, "include": ["src"] }`)
  writeGraphFile(t, hidden, "export class Hidden {}\n")
  writeGraphFile(t, filepath.Join(root, "src", "shown.ts"), "export class Shown {}\n")

  // hide makes the metadata of the source unknown, and answers a question for
  // its state by inspect.
  hide := func(disk *diskWitness, inspect func(string) (os.FileInfo, error)) {
    disk.metadata = func(path string) diskMetadata {
      if filepath.Base(path) == "hidden.ts" {
        return diskMetadata{}
      }
      return readDiskMetadata(path)
    }
    disk.inspect = inspect
  }
  refuse := func(disk *diskWitness) {
    hide(disk, func(string) (os.FileInfo, error) { return nil, os.ErrPermission })
    disk.read = func(path string) ([]byte, error) {
      if filepath.Base(path) == "hidden.ts" {
        return nil, os.ErrPermission
      }
      return os.ReadFile(path)
    }
  }
  proven := func(name string, digests []graph.SourceDigest, hiddenProven bool) {
    t.Helper()
    for file, want := range map[string]bool{"/src/hidden.ts": hiddenProven, "/src/shown.ts": true} {
      found := 0
      for _, digest := range digests {
        if strings.HasSuffix("/"+digest.File, file) {
          found++
          if digest.Checker == "" || (digest.Disk != "") != want {
            t.Errorf("%s: %s has the evidence %+v", name, file, digest)
          }
        }
      }
      if found != 1 {
        t.Errorf("%s: %s is in the evidence %d times", name, file, found)
      }
    }
  }

  program, _, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || program == nil {
    t.Fatalf("the project did not load: %v", err)
  }
  defer program.Close()
  disk := newDiskWitness(root)
  refuse(disk)
  prepared, err := prepareDump(program, disk, root, "tsconfig.json", "")
  if err != nil {
    t.Fatalf("a dump over a source of unknown state: %v", err)
  }
  proven("a dump", prepared.origin.Provenance.Sources, false)

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  refuse(session.disk)
  if err := session.captureState(); err != nil {
    t.Fatalf("a session over a source of unknown state: %v", err)
  }
  dump, mode, _, err := snapshotGraphState(session)
  if err != nil || dump == nil || mode != serveModeInitial || !hasDumpNode(*dump, "Hidden") {
    t.Fatalf("the first answer: dump:%v mode:%q error:%v", dump != nil, mode, err)
  }
  proven("the first answer", dump.Provenance.Sources, false)
  if dump, mode, changed, err := snapshotGraphState(session); err != nil || dump != nil || changed || mode != serveModeUnchanged {
    t.Errorf("the second answer: dump:%v mode:%q error:%v", dump != nil, mode, err)
  }
  session.disk.metadata, session.disk.inspect, session.disk.read = readDiskMetadata, os.Stat, os.ReadFile
  dump, mode, _, err = snapshotGraphState(session)
  if err != nil || dump == nil || mode != serveModeReload {
    t.Fatalf("a source that is shown again: dump:%v mode:%q error:%v", dump != nil, mode, err)
  }
  proven("a source that is shown again", dump.Provenance.Sources, true)

  for _, row := range []struct {
    name    string
    inspect func(string) (os.FileInfo, error)
    digest  bool
  }{
    {"a file", os.Stat, true},
    {"nothing", func(string) (os.FileInfo, error) { return nil, os.ErrNotExist }, false},
    {"a directory", func(string) (os.FileInfo, error) { return os.Stat(root) }, false},
  } {
    disk := newDiskWitness(root)
    hide(disk, row.inspect)
    hashes, digests, err := hashProgramSources(disk, program)
    if err != nil {
      t.Errorf("%s: %v", row.name, err)
    }
    for path := range hashes {
      if filepath.Base(path) == "hidden.ts" {
        if _, digest := digests[path]; digest != row.digest {
          t.Errorf("%s: a disk digest is %v, want %v", row.name, digest, row.digest)
        }
        delete(hashes, path)
        break
      }
    }
    if len(hashes) != 1 {
      t.Errorf("%s: the sources left beside the hidden one are %d, want 1", row.name, len(hashes))
    }
  }

  // A denied reading of a file that is there stays an error.
  denied := newDiskWitness(root)
  refuse(denied)
  denied.inspect = os.Stat
  if _, _, err := hashProgramSources(denied, program); !errors.Is(err, os.ErrPermission) {
    t.Errorf("a denied file gave %v", err)
  }
}
