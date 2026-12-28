package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestProjectInputReaderProvesNoAnswerOfAMovedPath verifies that a path whose
// link moves during a call leaves no proof of the new target under the old one
// (samchon/ttsc#2713).
//
//  1. Give a file read and a listing another physical path at their end, and
//     every call none at all. Require the native answer without proof.
//  2. Remove the file as soon as a call resolved its path. Require that the call
//     asked for its answer only afterwards, and that Stat and Lstat record the
//     file as missing.
//  3. Put a file in place of its directory at the same moment. Require that Stat
//     and Lstat record the entry as missing, since nothing stands below a file,
//     and that a record of the entry from before contradicts this answer.
//  4. Move a directory link at the same moment. Require the old path beside the
//     answer of the new target, and that the next call refuses that pair.
//
// @evidence contracts/testing.md#behavioral-verification Each production call runs on real entries, while the resolver it takes moves them or authors the path.
// @evidence contracts/testing.md#independent-expectations An answer belongs to the physical path that both ends of its call name, so any other pair proves nothing.
// @evidence contracts/testing.md#distinguishing-cases One path that stays keeps the proof beside a moved path, a path without a physical name, a removed file and one whose directory became a file, with and without an earlier answer about it. Both targets of the link hold the same name as different kinds, which tells whose answer was recorded.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls on one temporary directory. The directory link is a junction on Windows.
func TestProjectInputReaderProvesNoAnswerOfAMovedPath(t *testing.T) {
  directory := t.TempDir()
  file := filepath.Join(directory, "file")
  one, two := "/one", "/two"
  calls := map[string]func(*projectInputReader, string) error{
    "ReadFile":     func(r *projectInputReader, name string) error { _, err := r.ReadFile(name); return err },
    "ReadDir":      func(r *projectInputReader, name string) error { _, err := r.ReadDir(filepath.Dir(name)); return err },
    "Stat":         func(r *projectInputReader, name string) error { _, err := r.Stat(name); return err },
    "Lstat":        func(r *projectInputReader, name string) error { _, err := r.Lstat(name); return err },
    "EvalSymlinks": func(r *projectInputReader, name string) error { _, err := r.EvalSymlinks(name); return err },
    "Readlink":     func(r *projectInputReader, name string) error { _, err := r.Readlink(name); return err },
  }
  writeFile(t, file, "text")
  for call, ask := range calls {
    for _, row := range []struct {
      name   string
      paths  []*string
      proven bool
    }{
      {"stays", []*string{&one, &one}, true},
      {"moves", []*string{&one, &two}, call != "ReadFile" && call != "ReadDir"},
      {"has no physical name", []*string{nil, nil}, false},
      {"loses its physical name", []*string{&one, nil}, call != "ReadFile" && call != "ReadDir"},
    } {
      reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
      asked := 0
      reader.physicalPath = func(string) *string {
        asked++
        return row.paths[asked-1]
      }
      // A plain file has no link target.
      if err := ask(reader, file); (err != nil) != (call == "Readlink") {
        t.Errorf("%s of a path that %s answered the error %v", call, row.name, err)
      }
      if reader.incomplete == row.proven {
        t.Errorf("%s of a path that %s: proven = %t, want %t", call, row.name, !reader.incomplete, row.proven)
      }
    }
  }

  for _, call := range []string{"Stat", "Lstat", "EvalSymlinks", "Readlink"} {
    writeFile(t, file, "text")
    reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
    reader.physicalPath = func(name string) *string {
      if err := os.Remove(name); err != nil {
        t.Fatal(err)
      }
      return &one
    }
    if err := calls[call](reader, file); !errors.Is(err, os.ErrNotExist) {
      t.Errorf("%s asked for its answer before the physical path: %v", call, err)
    }
    if call != "Stat" && call != "Lstat" {
      continue
    }
    proof, failure := reader.compiler.predicateProof(file)
    if reader.incomplete || failure != "" || proof.Stat == nil || *proof.Stat != "missing" || proof.Realpath != nil {
      t.Errorf("%s of a file that vanished recorded %+v (%q, withdrawn: %t)", call, proof, failure, reader.incomplete)
    }
  }

  folder := filepath.Join(directory, "folder")
  for _, call := range []string{"Stat", "Lstat"} {
    for _, known := range []bool{false, true} {
      entry := filepath.Join(folder, "entry")
      writeFile(t, entry, "text")
      reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
      if known {
        if err := calls[call](reader, entry); err != nil {
          t.Fatal(err)
        }
      }
      reader.physicalPath = func(string) *string {
        if err := os.RemoveAll(folder); err != nil {
          t.Fatal(err)
        }
        writeFile(t, folder, "text")
        return &one
      }
      if err := calls[call](reader, entry); err == nil {
        t.Errorf("%s found an entry below a file", call)
      }
      proof, failure := reader.compiler.predicateProof(entry)
      if known {
        if failure != inputProofStatChanged {
          t.Errorf("%s below a file kept the record of the entry that stood there: %+v (%q)", call, proof, failure)
        }
      } else if reader.incomplete || failure != "" || proof.Stat == nil || *proof.Stat != "missing" || proof.Realpath != nil {
        t.Errorf("%s below a file recorded %+v (%q, withdrawn: %t)", call, proof, failure, reader.incomplete)
      }
      if err := os.Remove(folder); err != nil {
        t.Fatal(err)
      }
    }
  }

  // The physical spelling of a temporary directory can differ from its name.
  root, err := filepath.EvalSymlinks(directory)
  if err != nil {
    t.Fatal(err)
  }
  link, before, after := filepath.Join(directory, "link"), filepath.Join(root, "before"), filepath.Join(root, "after")
  writeFile(t, filepath.Join(before, "entry"), "text")
  if err := os.MkdirAll(filepath.Join(after, "entry"), 0o755); err != nil {
    t.Fatal(err)
  }
  for _, row := range []struct{ call, below string }{
    {"Stat", "entry"},
    {"Lstat", "entry"},
    {"Readlink", "entry"},
    // EvalSymlinks refuses a path below a junction.
    {"EvalSymlinks", ""},
  } {
    linkWorkspaceDirectory(t, link, before)
    name := filepath.Join(link, row.below)
    reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
    resolve := reader.physicalPath
    reader.physicalPath = func(name string) *string {
      physical := resolve(name)
      if err := os.Remove(link); err != nil {
        t.Fatal(err)
      }
      linkWorkspaceDirectory(t, link, after)
      return physical
    }
    _ = calls[row.call](reader, name)

    var ofNewTarget bool
    var physical string
    if row.call == "Readlink" {
      sum := sha256.Sum256([]byte("directory\x00"))
      predicate := reader.nativeInputs[name]
      ofNewTarget = predicate.Digest == hex.EncodeToString(sum[:])
      if predicate.Realpath != nil {
        physical = *predicate.Realpath
      }
    } else {
      proof, _ := reader.compiler.predicateProof(name)
      // EvalSymlinks records no kind.
      ofNewTarget = row.call == "EvalSymlinks" && proof.Stat == nil || proof.Stat != nil && *proof.Stat == "directory"
      if proof.Realpath != nil {
        physical = proof.Realpath.Path
      }
    }
    if want := filepath.Join(before, row.below); reader.incomplete || !ofNewTarget || physical != want {
      t.Errorf("%s during a move recorded the path %q (answer of the new target: %t, withdrawn: %t), want %q", row.call, physical, ofNewTarget, reader.incomplete, want)
    }

    reader.physicalPath = resolve
    _ = calls[row.call](reader, name)
    if _, failure := reader.compiler.predicateProof(name); !reader.incomplete && failure != inputProofRealpathChanged {
      t.Errorf("%s after a move accepted the earlier record (%q)", row.call, failure)
    }
    if err := os.Remove(link); err != nil {
      t.Fatal(err)
    }
  }
}
