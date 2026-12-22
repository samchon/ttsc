package rule

import (
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "runtime"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// authoredEntry is one entry of the authored reader.
type authoredEntry struct {
  name string
  mode fs.FileMode
  size int64
}

func (e authoredEntry) Name() string       { return e.name }
func (e authoredEntry) Size() int64        { return e.size }
func (e authoredEntry) Mode() fs.FileMode  { return e.mode }
func (e authoredEntry) ModTime() time.Time { return time.Unix(e.size, 0) }
func (e authoredEntry) IsDir() bool        { return e.mode.IsDir() }
func (e authoredEntry) Sys() any           { return nil }

// authoredInputs answers every read from its fields and counts the reads.
type authoredInputs struct {
  content  string
  target   authoredEntry
  entry    authoredEntry
  children []authoredEntry
  link     string
  physical string
  failure  error
  reads    int
  dropped  int
}

func (r *authoredInputs) ReadFile(string) ([]byte, error) {
  r.reads++
  return []byte(r.content), r.failure
}

func (r *authoredInputs) Stat(string) (os.FileInfo, error) {
  r.reads++
  return r.target, r.failure
}

func (r *authoredInputs) Lstat(string) (os.FileInfo, error) {
  r.reads++
  return r.entry, r.failure
}

func (r *authoredInputs) ReadDir(string) ([]os.DirEntry, error) {
  r.reads++
  entries := make([]os.DirEntry, 0, len(r.children))
  for _, child := range r.children {
    entries = append(entries, fs.FileInfoToDirEntry(child))
  }
  return entries, r.failure
}

func (r *authoredInputs) Readlink(string) (string, error) {
  r.reads++
  return r.link, r.failure
}

func (r *authoredInputs) EvalSymlinks(string) (string, error) {
  r.reads++
  return r.physical, r.failure
}

func (r *authoredInputs) WalkDir(root string, visit fs.WalkDirFunc) error {
  return WalkProjectInputs(r, root, visit)
}

func (r *authoredInputs) Unavailable() { r.dropped++ }

// TestProjectInputTraceStandsWhileItsReadsAnswerTheSame verifies a trace stands
// exactly while the reads a rule made would answer the same.
//
//  1. Make one read, change one property of the inputs, and ask the trace.
//  2. Answer one read in two ways. The trace never stands again, even after the
//     first answer returns.
//  3. Repeat a read. The trace asks for it once, and reads through the new
//     reader afterwards.
//  4. Ask which source files the reads can depend on, before and after another
//     read.
//
// @evidence contracts/testing.md#behavioral-verification Reads pass through the public trace and Stands or Touches answers for them.
// @evidence contracts/testing.md#independent-expectations Each row changes one authored property that the read returned or did not return.
// @evidence contracts/testing.md#distinguishing-cases Bytes, target and entry modes, entry names and kinds, link texts, resolved paths and failures count; sizes, times and the answers of other reads do not.
// @evidence contracts/testing.md#execution-ownership The reader is authored in memory. Two directories on disk and a link, a junction on Windows, give Touches real spellings.
func TestProjectInputTraceStandsWhileItsReadsAnswerTheSame(t *testing.T) {
  reads := map[string]func(ProjectInputReader){
    "ReadFile":     func(r ProjectInputReader) { _, _ = r.ReadFile("input") },
    "Stat":         func(r ProjectInputReader) { _, _ = r.Stat("input") },
    "Lstat":        func(r ProjectInputReader) { _, _ = r.Lstat("input") },
    "ReadDir":      func(r ProjectInputReader) { _, _ = r.ReadDir("input") },
    "Readlink":     func(r ProjectInputReader) { _, _ = r.Readlink("input") },
    "EvalSymlinks": func(r ProjectInputReader) { _, _ = r.EvalSymlinks("input") },
  }
  author := func() *authoredInputs {
    return &authoredInputs{
      content:  "text",
      target:   authoredEntry{name: "input", mode: 0o644, size: 1},
      entry:    authoredEntry{name: "input", mode: fs.ModeSymlink, size: 1},
      children: []authoredEntry{{name: "child", mode: 0o644, size: 1}},
      link:     "target",
      physical: "/target",
    }
  }
  for _, row := range []struct {
    change string
    apply  func(*authoredInputs)
    // moved names the reads whose answer the change moves.
    moved []string
  }{
    {change: "nothing", apply: func(*authoredInputs) {}},
    {change: "bytes", apply: func(r *authoredInputs) { r.content = "Text" }, moved: []string{"ReadFile"}},
    {change: "target mode", apply: func(r *authoredInputs) { r.target.mode = fs.ModeDir }, moved: []string{"Stat"}},
    {change: "entry mode", apply: func(r *authoredInputs) { r.entry.mode = 0o644 }, moved: []string{"Lstat"}},
    {change: "a new entry", apply: func(r *authoredInputs) {
      r.children = append(r.children, authoredEntry{name: "second"})
    }, moved: []string{"ReadDir"}},
    {change: "an entry's kind", apply: func(r *authoredInputs) { r.children[0].mode = fs.ModeDir }, moved: []string{"ReadDir"}},
    {change: "link text", apply: func(r *authoredInputs) { r.link = "other" }, moved: []string{"Readlink"}},
    {change: "physical path", apply: func(r *authoredInputs) { r.physical = "/other" }, moved: []string{"EvalSymlinks"}},
    {change: "sizes and times", apply: func(r *authoredInputs) {
      r.target.size, r.entry.size, r.children[0].size = 2, 2, 2
    }},
    {change: "a failure without text", apply: func(r *authoredInputs) { r.failure = errors.New("") }, moved: []string{"ReadFile", "Stat", "Lstat", "ReadDir", "Readlink", "EvalSymlinks"}},
  } {
    for name, read := range reads {
      inputs := author()
      trace := NewProjectInputTrace(inputs)
      read(trace)
      row.apply(inputs)
      want := true
      for _, moved := range row.moved {
        want = want && moved != name
      }
      if got := trace.Stands(inputs); got != want {
        t.Errorf("%s after a change of %s: stands = %t, want %t", name, row.change, got, want)
      }
    }
  }

  inputs := author()
  trace := NewProjectInputTrace(inputs)
  _, _ = trace.ReadFile("input")
  inputs.content = "other"
  _, _ = trace.ReadFile("input")
  inputs.content = "text"
  if trace.Stands(inputs) {
    t.Error("a trace with two answers to one read stands")
  }

  first, second := author(), author()
  trace = NewProjectInputTrace(first)
  _, _ = trace.ReadFile("input")
  _, _ = trace.ReadFile("input")
  if !trace.Stands(second) || second.reads != 1 {
    t.Errorf("a repeated read was asked for %d times, want once", second.reads)
  }
  second.content = "newer"
  if content, _ := trace.ReadFile("input"); string(content) != "newer" || trace.Stands(second) {
    t.Errorf("a read after the comparison returned %q, or did not count", content)
  }
  trace.Unavailable()
  if first.dropped != 0 || second.dropped != 1 {
    t.Errorf("withdrawals = %d and %d, want them at the current reader", first.dropped, second.dropped)
  }

  root := t.TempDir()
  file, listed := filepath.Join(root, "read.ts"), filepath.Join(root, "listed")
  if err := os.Mkdir(listed, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(file, []byte("read"), 0o644); err != nil {
    t.Fatal(err)
  }
  native := NewProjectInputTrace(nil)
  if content, err := native.ReadFile(file); err != nil || string(content) != "read" || !native.Stands(nil) {
    t.Fatalf("a native read returned %q, %v", content, err)
  }
  inside := filepath.Join(listed, "one.ts")
  if !native.Touches(file) || native.Touches(filepath.Join(root, "other.ts")) || native.Touches(inside) {
    t.Error("one read file must touch itself alone")
  }
  if _, err := native.ReadDir(listed); err != nil {
    t.Fatal(err)
  }
  if !native.Touches(file) || !native.Touches(inside) || native.Touches(filepath.Join(listed, "deep", "one.ts")) {
    t.Error("a listing must touch the files of its own directory alone")
  }
  // The rule and the change may spell one directory differently.
  alias := filepath.Join(root, "alias")
  linkFolder := os.Symlink
  if runtime.GOOS == "windows" {
    linkFolder = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  if err := linkFolder(listed, alias); err != nil {
    t.Fatal(err)
  }
  if !native.Touches(filepath.Join(alias, "one.ts")) {
    t.Error("a listing lost the file that another spelling names")
  }
  if err := os.WriteFile(inside, []byte("one"), 0o644); err != nil {
    t.Fatal(err)
  }
  through := NewProjectInputTrace(nil)
  if _, err := through.ReadFile(filepath.Join(alias, "one.ts")); err != nil {
    t.Fatal(err)
  }
  if !through.Touches(inside) || through.Touches(filepath.Join(listed, "two.ts")) {
    t.Error("a file read through a link must touch its physical path alone")
  }
}
