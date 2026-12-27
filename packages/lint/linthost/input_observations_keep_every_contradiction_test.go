package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "path/filepath"
  "slices"
  "testing"
  "time"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestInputObservationsKeepEveryContradiction verifies which two answers about
// one path can both be true, and that a refused path stays refused.
//
// A stored check result is reused while every recorded answer still holds. Two
// answers that cannot hold together prove that the disk changed while the
// Program was built.
//
//  1. Give one ledger two answers in both orders, then repeat both of them.
//  2. Give the answers to two ledgers and merge those.
//  3. Require the authored reason, or both answers in one proof.
//
// @evidence contracts/testing.md#behavioral-verification The ledger takes, merges and publishes the answers as it does for a compiler and for a kept result.
// @evidence contracts/testing.md#independent-expectations A path is a file, a directory or missing, and only a file has text and only a directory has entries. That fixes every row.
// @evidence contracts/testing.md#distinguishing-cases Each kind of answer contradicts itself and each other kind, and every pair that can hold together stands beside them.
// @evidence contracts/testing.md#execution-ownership Answers are authored in memory, and no input is read.
func TestInputObservationsKeepEveryContradiction(t *testing.T) {
  type answer = transformInputObservation
  file := func(exists bool) answer { return answer{FileExists: &exists} }
  directory := func(exists bool) answer { return answer{DirectoryExists: &exists} }
  stat := func(kind string) answer { return answer{Stat: &kind} }
  text := func(hash string) answer {
    return answer{ReadFile: &transformInputReadObservation{OK: true, Hash: hash}}
  }
  unread := answer{ReadFile: &transformInputReadObservation{}}
  realpath := func(path string) answer { return answer{Realpath: realpathObservation(path)} }
  entries := func(directories, files []string) answer {
    return answer{AccessibleEntries: &transformInputEntriesObservation{Directories: directories, Files: files}}
  }
  a, b := []string{"a"}, []string{"b"}
  listed, empty := entries(nil, a), entries(nil, nil)

  path := filepath.Join(t.TempDir(), "input")
  for _, row := range []struct {
    name          string
    first, second answer
    want          inputProofFailure
  }{
    // One question with two answers.
    {"a file came or went", file(true), file(false), inputProofFileExistsChanged},
    {"a directory came or went", directory(true), directory(false), inputProofDirectoryExistsChanged},
    {"another kind", stat("file"), stat("missing"), inputProofStatChanged},
    {"another text", text("one"), text("two"), inputProofContentChanged},
    {"a text and a failed read", text(""), unread, inputProofContentChanged},
    {"another physical path", realpath("/one"), realpath("/two"), inputProofRealpathChanged},
    {"a physical path and none", realpath("/one"), realpath(""), inputProofRealpathChanged},
    {"another file in the listing", listed, entries(nil, b), inputProofAccessibleEntriesChanged},
    {"another directory in the listing", entries(a, nil), entries(b, nil), inputProofAccessibleEntriesChanged},
    {"a file listed as a directory", listed, entries(a, nil), inputProofAccessibleEntriesChanged},

    // Two questions whose answers exclude each other.
    {"a file that is a directory", file(true), directory(true), inputProofPredicateConflict},
    {"a directory kind and a file", stat("directory"), file(true), inputProofPredicateConflict},
    {"a directory kind and no directory", stat("directory"), directory(false), inputProofPredicateConflict},
    {"a file kind and no file", stat("file"), file(false), inputProofPredicateConflict},
    {"a file kind and a directory", stat("file"), directory(true), inputProofPredicateConflict},
    {"a missing path and a file", stat("missing"), file(true), inputProofPredicateConflict},
    {"a missing path and a directory", stat("missing"), directory(true), inputProofPredicateConflict},
    {"an unknown kind", stat("socket"), file(false), inputProofPredicateConflict},
    {"a text and no file", text("one"), file(false), inputProofPredicateConflict},
    {"a text and a directory", text("one"), directory(true), inputProofPredicateConflict},
    {"a text and a directory kind", text("one"), stat("directory"), inputProofPredicateConflict},
    {"a text and a missing path", text("one"), stat("missing"), inputProofPredicateConflict},
    {"entries and a file", listed, file(true), inputProofPredicateConflict},
    {"entries and no directory", listed, directory(false), inputProofPredicateConflict},
    {"directory entries and no directory", entries(a, nil), directory(false), inputProofPredicateConflict},
    {"entries and a file kind", listed, stat("file"), inputProofPredicateConflict},
    {"entries and a missing path", listed, stat("missing"), inputProofPredicateConflict},
    {"entries and a text", listed, text("one"), inputProofPredicateConflict},

    // Answers that hold together.
    {name: "a directory is no file", first: file(false), second: directory(true)},
    {name: "a file is no directory", first: file(true), second: directory(false)},
    {name: "a missing path is neither", first: file(false), second: directory(false)},
    {name: "a directory kind and no file", first: stat("directory"), second: file(false)},
    {name: "a directory kind and a directory", first: stat("directory"), second: directory(true)},
    {name: "a file kind and a file", first: stat("file"), second: file(true)},
    {name: "a file kind and no directory", first: stat("file"), second: directory(false)},
    {name: "a missing path and no file", first: stat("missing"), second: file(false)},
    {name: "a missing path and no directory", first: stat("missing"), second: directory(false)},
    {name: "a text and a file", first: text("one"), second: file(true)},
    {name: "a text and no directory", first: text("one"), second: directory(false)},
    {name: "a text and a file kind", first: text("one"), second: stat("file")},
    {name: "a failed read and a directory", first: unread, second: directory(true)},
    {name: "entries and a directory", first: listed, second: directory(true)},
    {name: "entries and a directory kind", first: listed, second: stat("directory")},
    {name: "entries and no file", first: listed, second: file(false)},
    {name: "entries and a failed read", first: listed, second: unread},
    {name: "an empty listing and no directory", first: empty, second: directory(false)},
    {name: "an empty listing and a missing path", first: empty, second: stat("missing")},
    {name: "a physical path and a file", first: realpath("/one"), second: file(true)},
  } {
    for _, order := range [][2]answer{{row.first, row.second}, {row.second, row.first}} {
      single := newInputObservationFS(osvfs.FS())
      merged, other := newInputObservationFS(osvfs.FS()), newInputObservationFS(osvfs.FS())
      single.observe(path, observedInput{proof: order[0]})
      single.observe(path, observedInput{proof: order[1]})
      merged.observe(path, observedInput{proof: order[0]})
      other.observe(path, observedInput{proof: order[1]})
      merged.mergeFrom(other)
      for _, ledger := range []*inputObservationFS{single, merged} {
        for _, moment := range []string{"at once", "after both answers came again"} {
          if _, failure := ledger.predicateProof(path); failure != row.want {
            t.Errorf("%s: %s the path is refused for %q, want %q", row.name, moment, failure, row.want)
          }
          ledger.observe(path, observedInput{proof: order[0]})
          ledger.observe(path, observedInput{proof: order[1]})
        }
      }
      // A ledger that takes in a refused path refuses it as well.
      last := newInputObservationFS(osvfs.FS())
      last.observe(path, observedInput{proof: order[0]})
      last.mergeFrom(single)
      if _, failure := last.predicateProof(path); failure != row.want {
        t.Errorf("%s: a further ledger refuses the path for %q, want %q", row.name, failure, row.want)
      }
    }
  }
}

// TestInputObservationsShareAReadWithItsAlias verifies when a path may use the
// text that was read under its physical path.
//
//  1. Find a linked file by its alias and read it by its physical path.
//  2. Require the text for the alias only while both name one readable file.
//  3. Read through the alias and ask for the physical path.
//
// @evidence contracts/testing.md#behavioral-verification The ledger answers for the alias and for the physical path.
// @evidence contracts/testing.md#independent-expectations One physical file has one text, so the authored read holds for both of its names and for no other file.
// @evidence contracts/testing.md#distinguishing-cases Another physical path, a contradicted text and a failed read each keep the text from the alias.
// @evidence contracts/testing.md#execution-ownership Answers are authored in memory, and no input is read.
func TestInputObservationsShareAReadWithItsAlias(t *testing.T) {
  root := t.TempDir()
  alias, target, other := filepath.Join(root, "alias"), filepath.Join(root, "target"), filepath.Join(root, "other")
  read := func(ok bool, hash, physical string) observedInput {
    return observedInput{proof: transformInputObservation{
      ReadFile: &transformInputReadObservation{OK: ok, Hash: hash},
      Realpath: realpathObservation(physical),
    }}
  }
  for _, row := range []struct {
    name  string
    reads []observedInput
    want  string
  }{
    {"one file", []observedInput{read(true, "one", target)}, "one"},
    {"a target that moved on", []observedInput{read(true, "one", other)}, ""},
    {"a contradicted text", []observedInput{read(true, "one", target), read(true, "two", target)}, ""},
    {"a failed read", []observedInput{read(false, "", target)}, ""},
    {"no read", nil, ""},
  } {
    ledger := newInputObservationFS(osvfs.FS())
    ledger.observe(alias, observedInput{proof: transformInputObservation{FileExists: boolPointer(true), Realpath: realpathObservation(target)}})
    for _, answer := range row.reads {
      ledger.observe(target, answer)
    }
    proof, failure := ledger.predicateProof(alias)
    got := ""
    if proof.ReadFile != nil {
      got = proof.ReadFile.Hash
    }
    if failure != "" || got != row.want || (proof.ReadFile != nil) != (row.want != "") {
      t.Errorf("%s: the alias has the text %q (%q), want %q", row.name, got, failure, row.want)
    }
  }

  ledger := newInputObservationFS(osvfs.FS())
  ledger.observe(alias, read(true, "one", target))
  proof, failure := ledger.predicateProof(target)
  if failure != "" || proof.ReadFile == nil || proof.ReadFile.Hash != "one" {
    t.Errorf("the physical path of a read has the proof %+v (%q)", proof, failure)
  }
  if paths := ledger.observedPaths(); !slices.Equal(paths, []string{alias}) {
    t.Errorf("a read through the alias asked about %q", paths)
  }
}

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
      ofNewTarget = proof.Stat == nil || *proof.Stat == "directory"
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

// TestReadSettledFileRefusesAFileThatChangesDuringTheRead verifies that a
// content is bound to its path only when nothing about the file moved.
//
//  1. Change the file while the read resolves its path for the first time, which
//     is after the first look at the file and before its content is read.
//  2. Require the content without a settled read, and a settled one for a file
//     that stays.
//
// @evidence contracts/testing.md#behavioral-verification The read of a JSON config and of a contributor runs on a real file, and only the moment of the edit is authored.
// @evidence contracts/testing.md#independent-expectations Every row changes one fact of the file between the two looks, so the two looks cannot agree.
// @evidence contracts/testing.md#distinguishing-cases Length, time, permission, a replaced and a removed file change one at a time beside a file that stays.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls on one temporary directory. A system that locks an open file or keeps no permission leaves out the row it cannot perform.
func TestReadSettledFileRefusesAFileThatChangesDuringTheRead(t *testing.T) {
  directory := t.TempDir()
  file, other := filepath.Join(directory, "file"), filepath.Join(directory, "other")
  physical := "/file"
  for _, row := range []struct {
    name    string
    change  func() error
    settled bool
  }{
    {name: "stays", change: func() error { return nil }, settled: true},
    {name: "grows", change: func() error { return os.WriteFile(file, []byte("longer text"), 0o644) }},
    {name: "is touched", change: func() error { return os.Chtimes(file, time.Time{}, time.Unix(1, 0)) }},
    {name: "loses a permission", change: func() error { return os.Chmod(file, 0o444) }},
    {name: "is replaced", change: func() error { return os.Rename(other, file) }},
    {name: "is removed", change: func() error { return os.Remove(file) }},
  } {
    // Each row starts with a new entry, whatever the row before it left.
    if err := os.Chmod(file, 0o644); err != nil && !os.IsNotExist(err) {
      t.Fatal(err)
    }
    writeFile(t, file, "text")
    writeFile(t, other, "text")
    looks := 0
    var failed error
    content, _, settled, err := readSettledFile(file, func(string) *string {
      if looks++; looks == 1 {
        failed = row.change()
      }
      return &physical
    })
    if failed != nil {
      t.Logf("a file that %s cannot be played here: %v", row.name, failed)
      continue
    }
    if err != nil || len(content) == 0 || looks != 2 || settled != row.settled {
      t.Errorf("a file that %s: settled = %t after %d looks with %q (%v), want %t", row.name, settled, looks, content, err, row.settled)
    }
  }
}

// linkMovedAfterAnswer moves a link before it names the physical path that
// belongs to an answer already given.
type linkMovedAfterAnswer struct {
  vfs.FS
  move func()
}

func (fs linkMovedAfterAnswer) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  fs.move()
  return fs.FS.Realpath(path)
}

// TestInputObservationsRefuseAnAnswerFromBeforeAMove verifies that the ledger
// of the compiler's own questions never lets an answer stand for a target that
// a link reached later.
//
// The ledger names the physical path only for a path that exists, which spares
// every failed lookup a resolution. An answer is safe in that order because it
// is recorded itself and asked again.
//
//  1. Ask one question through a directory link that moves to an empty directory
//     right after the answer.
//  2. Ask again through a second ledger, and join it to the first.
//  3. Require the refusal that names the answer.
//
// @evidence contracts/testing.md#behavioral-verification The ledger asks a real filesystem, and its join is the comparison a kept Program makes.
// @evidence contracts/testing.md#independent-expectations The entry exists only below the first target, so no answer about it holds after the move.
// @evidence contracts/testing.md#distinguishing-cases Each question that also names a physical path has its own row and its own reason.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls on one temporary directory. The directory link is a junction on Windows.
func TestInputObservationsRefuseAnAnswerFromBeforeAMove(t *testing.T) {
  directory := t.TempDir()
  link, before, after := filepath.Join(directory, "link"), filepath.Join(directory, "before"), filepath.Join(directory, "after")
  writeFile(t, filepath.Join(before, "inner", "file"), "text")
  if err := os.Mkdir(after, 0o755); err != nil {
    t.Fatal(err)
  }
  for _, row := range []struct {
    name, below string
    ask         func(fs vfs.FS, path string)
    want        inputProofFailure
  }{
    {"FileExists", "inner/file", func(fs vfs.FS, path string) { fs.FileExists(shimtspath.RootedFilePathFromAbsolute(path)) }, inputProofFileExistsChanged},
    {"ReadFile", "inner/file", func(fs vfs.FS, path string) { fs.ReadFile(shimtspath.RootedFilePathFromAbsolute(path)) }, inputProofContentChanged},
    {"DirectoryExists", "inner", func(fs vfs.FS, path string) {
      fs.DirectoryExists(shimtspath.RootedDirectoryPathFromAbsolute(path))
    }, inputProofDirectoryExistsChanged},
    {"Stat of a file", "inner/file", func(fs vfs.FS, path string) { fs.Stat(shimtspath.RootedPathFromAbsolute(path)) }, inputProofStatChanged},
    {"Stat of a directory", "inner", func(fs vfs.FS, path string) { fs.Stat(shimtspath.RootedPathFromAbsolute(path)) }, inputProofStatChanged},
  } {
    linkWorkspaceDirectory(t, link, before)
    path := filepath.Join(link, row.below)
    kept := newInputObservationFS(linkMovedAfterAnswer{FS: osvfs.FS(), move: func() {
      if err := os.Remove(link); err != nil {
        t.Fatal(err)
      }
      linkWorkspaceDirectory(t, link, after)
    }})
    row.ask(kept, path)
    if _, failure := kept.predicateProof(path); failure != "" {
      t.Errorf("%s: the first answer is refused for %q", row.name, failure)
    }
    current := newInputObservationFS(osvfs.FS())
    row.ask(current, path)
    kept.mergeFrom(current)
    if _, failure := kept.predicateProof(path); failure != row.want {
      t.Errorf("%s: an answer from before the move is refused for %q, want %q", row.name, failure, row.want)
    }
    if err := os.Remove(link); err != nil {
      t.Fatal(err)
    }
  }
}

// TestRulePredicatesNameWhatTheyCannotProve verifies the reason a check gives
// for a configuration input that cannot be proved, and the records it publishes
// for the others.
//
//  1. Attach the recorded inputs of a row to an empty set of observations.
//  2. Require the authored reason and the kinds and scopes that remain.
//
// @evidence contracts/testing.md#behavioral-verification The projection that a check publishes runs over authored records.
// @evidence contracts/testing.md#independent-expectations One input has one content and one physical path, so records of one kind may differ in their scope alone.
// @evidence contracts/testing.md#distinguishing-cases Digest, physical path and stability change one at a time, beside a record of another kind, a second scope and an equal record.
// @evidence contracts/testing.md#execution-ownership Records are authored in memory. Content mappers are a fake that only declares its inputs.
func TestRulePredicatesNameWhatTheyCannotProve(t *testing.T) {
  one, two := "/one", "/two"
  record := func(kind, scope, digest string, physical *string) configDependencyFingerprint {
    return configDependencyFingerprint{Path: "input", Kind: kind, Scope: scope, Digest: digest, Realpath: physical, IdentityStable: true}
  }
  unstable := record("file", "watch", "1", &one)
  unstable.IdentityStable = false
  base := record("file", "watch", "1", &one)
  for _, row := range []struct {
    name    string
    inputs  []configDependencyFingerprint
    read    *nativeInputPredicate
    failure string
    want    []string
  }{
    {name: "one record", inputs: []configDependencyFingerprint{base}, want: []string{"file:watch"}},
    {name: "an equal record", inputs: []configDependencyFingerprint{base, base}, want: []string{"file:watch"}},
    {name: "another scope", inputs: []configDependencyFingerprint{base, record("file", "cache", "1", &one)}, want: []string{"file:cache", "file:watch"}},
    {name: "another kind", inputs: []configDependencyFingerprint{base, record("entry", "watch", "2", nil)}, want: []string{"entry:watch", "file:watch"}},
    {name: "another content", inputs: []configDependencyFingerprint{base, record("file", "cache", "2", &one)}, failure: "config-predicate-conflict", want: []string{"file:cache", "file:watch"}},
    {name: "another physical path", inputs: []configDependencyFingerprint{base, record("file", "cache", "1", &two)}, failure: "config-predicate-conflict", want: []string{"file:cache", "file:watch"}},
    {name: "no stable identity", inputs: []configDependencyFingerprint{unstable}, failure: "config-identity-unavailable", want: []string{"file:watch"}},
    {name: "a stable and an unstable identity", inputs: []configDependencyFingerprint{unstable, record("file", "cache", "1", &one)}, failure: "config-predicate-conflict", want: []string{"file:cache", "file:watch"}},
    {name: "a contributor that read another content", inputs: []configDependencyFingerprint{base},
      read: &nativeInputPredicate{Kind: "file", Scope: "cache", Digest: "2", Realpath: &one, IdentityStable: true}, failure: "config-predicate-conflict", want: []string{"file:cache", "file:watch"}},
  } {
    reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
    if row.read != nil {
      reader.nativeInputs["input"] = *row.read
    }
    observations, failures := map[string]transformInputObservation{}, map[string]string{}
    prog := &program{configInputs: row.inputs, inputReader: reader}
    paths := prog.attachRulePredicates(observations, failures, func(name string) string { return "key/" + name })
    if !slices.Equal(paths, []string{"key/input"}) || failures["key/input"] != row.failure {
      t.Errorf("%s: %q is refused for %q, want %q", row.name, paths, failures["key/input"], row.failure)
    }
    var got []string
    for _, predicate := range observations["key/input"].NativePredicates {
      got = append(got, predicate.Kind+":"+predicate.Scope)
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s: published %q, want %q", row.name, got, row.want)
    }
  }

  // An input that a content mapper only declares was never observed.
  for _, row := range []struct {
    name    string
    mappers declaredInputs
    want    bool
  }{
    {name: "no declared input", want: true},
    {name: "a declared input", mappers: declaredInputs{names: []string{"input"}}},
    {name: "mappers that failed", mappers: declaredInputs{err: errors.New("failed")}},
  } {
    if got := declaresNoInputs(row.mappers); got != row.want {
      t.Errorf("%s: complete = %t, want %t", row.name, got, row.want)
    }
  }
}

// declaredInputs stands for the content mappers of a Program.
type declaredInputs struct {
  names []string
  err   error
}

func (d declaredInputs) Dependencies() ([]string, error) { return d.names, d.err }
