package main

import (
  "crypto/sha256"
  "encoding/hex"
  "path/filepath"
  "testing"

  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLoadedInputsContradictOnlyMovedAnswers verifies a directory's captured
// state contradicts the load only when the disk answers the compiler's own
// question differently now.
//
// A missed contradiction confirms a graph of older inputs, and an invented one
// reloads the project on every request.
//
//  1. Give one directory with a file and a folder the answers a load could have
//     got about its members and its physical place.
//  2. Ask about a path the load never asked about, and one missing both times.
//  3. Give a file with a byte order mark the texts a load could have read.
//
// @evidence contracts/testing.md#behavioral-verification The real decision asks the compiler's filesystem about an authored directory and compares it with each supplied answer.
// @evidence contracts/testing.md#independent-expectations The members are the ones the test creates, and the physical place comes from the standard library.
// @evidence contracts/testing.md#distinguishing-cases Files and folders move alone, and an answer about members counts only where the state depends on them. A folder that was a link moves while its name stays, and an answer that names no links says nothing about them. A moved place differs from both the captured and the current one, while a difference from one of them is a spelling. A byte order mark is no difference of a text.
// @evidence contracts/testing.md#execution-ownership One temporary directory and in-process values; no compiler session or program.
func TestLoadedInputsContradictOnlyMovedAnswers(t *testing.T) {
  directory, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  writeGraphFile(t, filepath.Join(directory, "a.txt"), "")
  writeGraphFile(t, filepath.Join(directory, "folder", "b.txt"), "")
  members := func(files, directories string) driver.TransformInputObservation {
    return driver.TransformInputObservation{AccessibleEntries: &driver.TransformInputEntriesObservation{
      Files: []string{files}, Directories: []string{directories},
    }}
  }
  linked := func(links ...string) driver.TransformInputObservation {
    answer := members("a.txt", "folder")
    answer.DirectoryLinks = append([]string{}, links...)
    return answer
  }
  place := func(ok bool, path string) driver.TransformInputObservation {
    return driver.TransformInputObservation{Realpath: &driver.TransformInputRealpathObservation{OK: ok, Path: path}}
  }
  listed := diskState{Exists: true, DirectoryEntries: true, Realpath: directory}
  elsewhere := filepath.Join(directory, "elsewhere")
  absent := false

  for _, row := range []struct {
    name   string
    answer driver.TransformInputObservation
    state  diskState
    want   bool
  }{
    {"the same members", members("a.txt", "folder"), listed, false},
    {"another file", members("b.txt", "folder"), listed, true},
    {"another folder", members("a.txt", "other"), listed, true},
    {"the same members and no link", linked(), listed, false},
    {"a folder that was a link", linked("folder"), listed, true},
    {"members nothing depends on", members("b.txt", "other"), diskState{Exists: true, Realpath: directory}, false},
    {"the same place", place(true, directory), listed, false},
    {"another place", place(true, elsewhere), listed, true},
    {"a place captured under another spelling", place(true, directory), diskState{Exists: true, Realpath: elsewhere}, false},
    {"a place only the capture still finds", place(true, elsewhere), diskState{Exists: true, Realpath: elsewhere}, false},
    {"an unknown place", place(false, ""), listed, false},
    {"missing both times", driver.TransformInputObservation{FileExists: &absent}, diskState{}, false},
  } {
    loaded := &loadedInputs{
      fs:              driver.DefaultFS(),
      caseSensitivity: shimvfs.CaseSensitivityOf(driver.DefaultFS()),
      answers:         map[string]driver.TransformInputObservation{},
    }
    loaded.answers[loaded.key(directory)] = row.answer
    if loaded.contradicts(directory, row.state) != row.want {
      t.Errorf("%s: contradiction is not %v", row.name, row.want)
    }
    if loaded.contradicts(elsewhere, listed) {
      t.Errorf("%s: a path nobody asked about contradicted the load", row.name)
    }
  }

  // The compiler decodes what it reads, so its hash is not the one of the bytes.
  raw, text := "\xef\xbb\xbfnow", "now"
  file := filepath.Join(directory, "a.txt")
  writeGraphFile(t, file, raw)
  hash := func(content string) [sha256.Size]byte { return sha256.Sum256([]byte(content)) }
  read := func(content string) *driver.TransformInputReadObservation {
    sum := hash(content)
    return &driver.TransformInputReadObservation{OK: true, Hash: hex.EncodeToString(sum[:])}
  }
  refused := &driver.TransformInputReadObservation{}
  for _, row := range []struct {
    name   string
    path   string
    answer *driver.TransformInputReadObservation
    want   bool
  }{
    {"the same bytes", file, read(raw), false},
    {"the same text", file, read(text), false},
    {"another text", file, read("then"), true},
    {"a text that is gone", filepath.Join(directory, "gone.txt"), read(text), true},
    {"a file that could not be read", file, refused, true},
    {"a path that is no place", "a.txt", read(text), false},
  } {
    loaded := &loadedInputs{
      fs:              driver.DefaultFS(),
      caseSensitivity: shimvfs.CaseSensitivityOf(driver.DefaultFS()),
      answers:         map[string]driver.TransformInputObservation{},
    }
    loaded.answers[loaded.key(row.path)] = driver.TransformInputObservation{ReadFile: row.answer}
    state := diskState{Exists: row.path == file}
    if state.Exists {
      state.Hash = hash(raw)
    }
    if loaded.contradicts(row.path, state) != row.want {
      t.Errorf("%s: contradiction is not %v", row.name, row.want)
    }
    // A later request compares with what the compiler read, not with the disk.
    want := hash(raw)
    if row.name == "another text" {
      want = hash("then")
    }
    if row.path == file && loaded.hash(file, hash(raw)) != want {
      t.Errorf("%s: another hash is compared later", row.name)
    }
  }
}
