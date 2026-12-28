package linthost

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestASourceKeepsItsFileAndNeverLosesItsText verifies that a fix writes into the
// file it was given, and that the former text exists until the new one is whole.
//
// A write that empties the file first loses the text when the process ends or the
// disk is full. A rename keeps the text, but puts another file in the place, so
// the second name of a file goes on with the former text.
//
//  1. Write a longer, a shorter and an empty text into a file with a second name.
//     The same file holds the text under both names.
//  2. Look for the copy while the text is half written. It holds the former text
//     beside the file, and it is gone afterwards.
//  3. Fail after a part of a text that is longer or shorter than the former one.
//     The error comes back, and the file holds the former text.
//  4. Repeat a whole and a broken write for a file whose name leaves no room for a
//     longer one. The copy lies in the temporary folder of the system.
//  5. Refuse a write-protected file and a missing one. Nothing is left beside them.
//
// @evidence contracts/testing.md#behavioral-verification The production writer runs over real files, and both places of the copy are read during and after each write.
// @evidence contracts/testing.md#independent-expectations Each row states the text that must be in the file. That both names are one file is the answer of the system, and so is the limit of 255 for a name.
// @evidence contracts/testing.md#distinguishing-cases The new text is longer, shorter or empty, whole or broken off. A write that empties first fails the second step, a rename fails the first and the fifth, and a writer that knows only the folder of the file fails the fourth.
// @evidence contracts/testing.md#execution-ownership One in-process unit with small files in folders that the test removes. It points the temporary folder of the process to one of them.
func TestASourceKeepsItsFileAndNeverLosesItsText(t *testing.T) {
  const old = "let former = 1;\n"
  broken := errors.New("the disk is full")
  temporary := t.TempDir()
  for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
    t.Setenv(name, temporary)
  }
  long := strings.Repeat("a", 247) + ".ts"
  for _, row := range []struct {
    name  string
    file  string
    parts [2]string
    fails error
    want  string
  }{
    {"a longer text", "a.ts", [2]string{"const former = 1;\n", "const further = 2;\n"}, nil, "const former = 1;\nconst further = 2;\n"},
    {"a shorter text", "a.ts", [2]string{"let a", ";\n"}, nil, "let a;\n"},
    {"an empty text", "a.ts", [2]string{}, nil, ""},
    {"a longer text broken off", "a.ts", [2]string{"const former = 1;\n", "const fur"}, broken, old},
    {"a shorter text broken off", "a.ts", [2]string{"let", " a"}, broken, old},
    {"a long name", long, [2]string{"let a", ";\n"}, nil, "let a;\n"},
    {"a long name broken off", long, [2]string{"let", " a"}, broken, old},
  } {
    folder := t.TempDir()
    path, second := filepath.Join(folder, row.file), filepath.Join(folder, "b.ts")
    place, other := folder, temporary
    if row.file == long {
      place, other = temporary, folder
    }
    if err := os.WriteFile(path, []byte(old), 0o644); err != nil {
      t.Fatal(err)
    }
    if err := os.Link(path, second); err != nil {
      t.Fatal(err)
    }
    err := overwriteSource(path, []byte(old), func(file *os.File) error {
      if _, err := file.WriteString(row.parts[0]); err != nil {
        return err
      }
      if copies := sourceCopies(t, place); len(copies) != 1 || copies[0] != old {
        t.Errorf("%s: the copies of a half written file are %q, want %q", row.name, copies, old)
      }
      if copies := sourceCopies(t, other); len(copies) != 0 {
        t.Errorf("%s: %q lies in the other folder", row.name, copies)
      }
      if _, err := file.WriteString(row.parts[1]); err != nil {
        return err
      }
      return row.fails
    })
    if !errors.Is(err, row.fails) {
      t.Errorf("%s: error %v, want %v", row.name, err, row.fails)
    }
    for _, name := range []string{path, second} {
      if text, err := os.ReadFile(name); err != nil || string(text) != row.want {
        t.Errorf("%s: %s holds %q, %v; want %q", row.name, filepath.Base(name), text, err, row.want)
      }
    }
    if copies := append(sourceCopies(t, folder), sourceCopies(t, temporary)...); len(copies) != 0 {
      t.Errorf("%s: %q stays", row.name, copies)
    }
  }

  folder := t.TempDir()
  path := filepath.Join(folder, "a.ts")
  if err := os.WriteFile(path, []byte(old), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.Chmod(path, 0o444); err != nil {
    t.Fatal(err)
  }
  // The superuser may write into a protected file, so the answer of the system
  // decides the row.
  probe, refused := os.OpenFile(path, os.O_WRONLY, 0)
  if refused == nil {
    probe.Close()
  }
  wrote, err := writeEditedSource(path, old, "let next = 1;\n")
  want := old
  if refused == nil {
    want = "let next = 1;\n"
  }
  if text, readErr := os.ReadFile(path); wrote != (refused == nil) || (err == nil) != (refused == nil) || readErr != nil || string(text) != want {
    t.Errorf("the protected file: wrote %t, error %v, text %q; the system answers %v", wrote, err, text, refused)
  }
  if err := os.Chmod(path, 0o644); err != nil {
    t.Fatal(err)
  }
  if err := overwriteSource(filepath.Join(folder, "missing.ts"), nil, func(*os.File) error { return nil }); !errors.Is(err, os.ErrNotExist) {
    t.Errorf("a missing file: %v", err)
  }
  if entries, err := os.ReadDir(folder); err != nil || len(entries) != 1 {
    t.Errorf("the folder holds %v, %v; want the source alone", entries, err)
  }
}

// sourceCopies reads what lies in folder beside its TypeScript files.
func sourceCopies(t *testing.T, folder string) []string {
  t.Helper()
  entries, err := os.ReadDir(folder)
  if err != nil {
    t.Fatal(err)
  }
  copies := []string{}
  for _, entry := range entries {
    if strings.HasSuffix(entry.Name(), ".ts") {
      continue
    }
    text, err := os.ReadFile(filepath.Join(folder, entry.Name()))
    if err != nil {
      t.Fatal(err)
    }
    copies = append(copies, string(text))
  }
  return copies
}
