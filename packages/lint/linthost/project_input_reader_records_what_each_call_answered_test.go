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

// TestProjectInputReaderRecordsWhatEachCallAnswered verifies the record each
// call of a contributor leaves, and which calls leave the check without proof.
//
//  1. Ask a missing path, a file, a directory and links with every call that
//     reads no text. Compare what the ledger holds with the authored tree, and
//     require that asking for the kind of a missing path resolves no physical
//     one (samchon/ttsc#2903).
//  2. Read a file and list a directory through a directory link.
//  3. Replace a file by a directory and ask for its link target again.
//
// @evidence contracts/testing.md#behavioral-verification Each call runs on real paths, and its record is what the check publishes.
// @evidence contracts/testing.md#independent-expectations The authored tree fixes every kind and physical path. The entry digests are computed here from the published encoding.
// @evidence contracts/testing.md#distinguishing-cases A link differs from its target, a missing path from a failed answer, and an entry that changed from one that stayed.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls. The directory link is a junction on Windows. The rows with a file link are left out where the system does not permit one.
func TestProjectInputReaderRecordsWhatEachCallAnswered(t *testing.T) {
  // The physical spelling of a temporary directory can differ from its name.
  named := t.TempDir()
  root, err := filepath.EvalSymlinks(named)
  if err != nil {
    t.Fatal(err)
  }
  at := func(name string) string { return filepath.Join(named, name) }
  writeFile(t, at("file"), "text")
  if err := os.Mkdir(at("directory"), 0o755); err != nil {
    t.Fatal(err)
  }
  writeFile(t, at("directory/inner"), "text")
  linkWorkspaceDirectory(t, at("alias"), at("directory"))
  linked := true
  if err := os.Symlink(at("file"), at("link")); err != nil {
    t.Logf("file links are not permitted here: %v", err)
    linked = false
  }
  calls := map[string]func(*projectInputReader, string) error{
    "Stat":         func(r *projectInputReader, name string) error { _, err := r.Stat(name); return err },
    "Lstat":        func(r *projectInputReader, name string) error { _, err := r.Lstat(name); return err },
    "EvalSymlinks": func(r *projectInputReader, name string) error { _, err := r.EvalSymlinks(name); return err },
    "Readlink":     func(r *projectInputReader, name string) error { _, err := r.Readlink(name); return err },
  }
  digest := func(entry string) string {
    sum := sha256.Sum256([]byte(entry))
    return hex.EncodeToString(sum[:])
  }
  for _, row := range []struct {
    call, name string
    // stat and physical are the recorded kind and the name of the physical
    // path, and entry is the encoded link entry.
    stat, physical, entry string
    withdrawn             bool
  }{
    {call: "Stat", name: "missing", stat: "missing"},
    {call: "Stat", name: "file", stat: "file", physical: "file"},
    {call: "Stat", name: "directory", stat: "directory", physical: "directory"},
    {call: "Stat", name: "link", stat: "file", physical: "file"},
    {call: "Stat", name: "alias", stat: "directory", physical: "directory"},
    {call: "Stat", name: "alias/inner", stat: "file", physical: "directory/inner"},
    {call: "Lstat", name: "alias/inner", stat: "file", physical: "directory/inner"},
    {call: "EvalSymlinks", name: "alias", physical: "directory"},
    {call: "Readlink", name: "alias", physical: "directory", entry: "symlink\x00" + at("directory")},
    {call: "Lstat", name: "missing", stat: "missing", entry: "missing\x00"},
    {call: "Lstat", name: "file", stat: "file", physical: "file"},
    {call: "Lstat", name: "directory", stat: "directory", physical: "directory"},
    {call: "Lstat", name: "link", withdrawn: true},
    {call: "EvalSymlinks", name: "missing", withdrawn: true},
    {call: "EvalSymlinks", name: "file", physical: "file"},
    {call: "EvalSymlinks", name: "link", physical: "file"},
    {call: "Readlink", name: "missing", entry: "missing\x00"},
    {call: "Readlink", name: "file", physical: "file", entry: "file\x00"},
    {call: "Readlink", name: "directory", physical: "directory", entry: "directory\x00"},
    {call: "Readlink", name: "link", physical: "file", entry: "symlink\x00" + at("file")},
  } {
    if row.name == "link" && !linked {
      continue
    }
    label := row.call + " of a " + row.name
    reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
    resolve, resolved := reader.physicalPath, 0
    reader.physicalPath = func(name string) *string {
      resolved++
      return resolve(name)
    }
    if err := calls[row.call](reader, at(row.name)); row.name == "missing" && !errors.Is(err, os.ErrNotExist) {
      t.Errorf("%s answered %v", label, err)
    }
    // Resolving walks the whole path, which a missing file has to be spared.
    if row.stat == "missing" && resolved != 0 {
      t.Errorf("%s resolved a physical path", label)
    }
    if reader.incomplete != row.withdrawn {
      t.Errorf("%s: withdrawn = %t, want %t", label, reader.incomplete, row.withdrawn)
    }

    var stat, physical, want string
    if row.physical != "" {
      want = filepath.Join(root, row.physical)
    }
    if row.entry != "" {
      predicate, recorded := reader.nativeInputs[at(row.name)]
      if !recorded || predicate.Kind != "entry" || predicate.Digest != digest(row.entry) || !predicate.IdentityStable {
        t.Errorf("%s recorded %+v", label, predicate)
      }
      if predicate.Realpath != nil {
        physical = *predicate.Realpath
      }
    }
    if row.entry == "" || row.stat != "" {
      proof, _ := reader.compiler.predicateProof(at(row.name))
      if proof.Stat != nil {
        stat = *proof.Stat
      }
      if proof.Realpath != nil {
        physical = proof.Realpath.Path
      }
      if row.entry == "" && len(reader.nativeInputs) != 0 {
        t.Errorf("%s recorded a link entry", label)
      }
    }
    if stat != row.stat {
      t.Errorf("%s recorded the kind %q, want %q", label, stat, row.stat)
    }
    if physical != want {
      t.Errorf("%s recorded the physical path %q, want %q", label, physical, want)
    }
  }

  reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
  content, readErr := reader.ReadFile(at("alias/inner"))
  entries, listErr := reader.ReadDir(at("alias"))
  if readErr != nil || listErr != nil || string(content) != "text" || len(entries) != 1 || reader.incomplete {
    t.Errorf("reads through a link answered %q (%v) and %v (%v), withdrawn = %t", content, readErr, entries, listErr, reader.incomplete)
  }
  if got := reader.realpaths[at("alias/inner")]; got == nil || *got != filepath.Join(root, "directory", "inner") {
    t.Errorf("a file read through a link has the physical path %v", got)
  }
  if got := reader.directoryInputs[at("alias")].Realpath; got == nil || *got != filepath.Join(root, "directory") {
    t.Errorf("a directory listed through a link has the physical path %v", got)
  }

  ask := func() {
    if _, err := reader.Readlink(at("file")); err == nil {
      t.Error("a plain entry has a link target")
    }
  }
  ask()
  ask()
  if reader.incomplete {
    t.Error("an entry that stayed withdrew the proof")
  }
  if err := os.Remove(at("file")); err != nil {
    t.Fatal(err)
  }
  if err := os.Mkdir(at("file"), 0o755); err != nil {
    t.Fatal(err)
  }
  ask()
  if !reader.incomplete {
    t.Error("an entry that became a directory kept the proof")
  }
}
