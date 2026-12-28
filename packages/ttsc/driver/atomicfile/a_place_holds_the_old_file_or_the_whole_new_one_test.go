package atomicfile

import (
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "testing"
)

// TestAPlaceHoldsTheOldFileOrTheWholeNewOne verifies that no failure of a writer
// changes the published file or leaves a second one beside it.
//
// A compilation snapshot holds the source text of a whole project. A stage that
// ran out of space left such a file behind on each failure (samchon/ttsc#3860).
//
//  1. Publish through each operation over an old file, and require the old bytes
//     at the place while the new ones are written.
//  2. Fail the write, close the file early and block the place, and require the
//     old state, the reason and an otherwise empty folder.
//  3. Leave a staging file behind, and require that Replace writes over it and
//     that ReplaceIn refuses it.
//
// @evidence contracts/testing.md#behavioral-verification Each operation publishes real files, and the folder is listed after every one.
// @evidence contracts/testing.md#independent-expectations The old and new bytes are literals of the test, and the listing names every file that may stand.
// @evidence contracts/testing.md#distinguishing-cases Success, a failed write, a failed close, a place that is a folder, a missing folder and an abandoned staging file differ in one step each.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders. Failures come from the supplied writer and from folders in the way, so they need no privilege.
func TestAPlaceHoldsTheOldFileOrTheWholeNewOne(t *testing.T) {
  const old, next = "an old and longer file", "new"
  refused := errors.New("refused")
  names := func(folder string) []string {
    t.Helper()
    entries, err := os.ReadDir(folder)
    if err != nil {
      t.Fatal(err)
    }
    var out []string
    for _, entry := range entries {
      out = append(out, entry.Name())
    }
    return out
  }
  read := func(path string) string {
    data, err := os.ReadFile(path)
    if err != nil {
      return err.Error()
    }
    return string(data)
  }
  put := func(path, text string) {
    t.Helper()
    if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
      t.Fatal(err)
    }
  }
  operations := map[string]func(folder string, write func(*os.File) error) error{
    "Stream": func(folder string, write func(*os.File) error) error {
      return Stream(filepath.Join(folder, "place"), write)
    },
    "Replace": func(folder string, write func(*os.File) error) error {
      return Replace(filepath.Join(folder, "place.next"), filepath.Join(folder, "place"), write)
    },
    "ReplaceIn": func(folder string, write func(*os.File) error) error {
      root, err := os.OpenRoot(folder)
      if err != nil {
        return err
      }
      defer root.Close()
      return ReplaceIn(root, "place.next", "place", write)
    },
  }
  for name, operation := range operations {
    t.Run(name, func(t *testing.T) {
      folder := t.TempDir()
      place := filepath.Join(folder, "place")
      for _, row := range []struct {
        name  string
        write func(*os.File) error
        want  error
      }{
        {"failed write", func(file *os.File) error {
          if err := whole([]byte("part"))(file); err != nil {
            return err
          }
          return refused
        }, refused},
        {"failed close", (*os.File).Close, os.ErrClosed},
      } {
        put(place, old)
        if err := operation(folder, row.write); !errors.Is(err, row.want) {
          t.Errorf("%s: %v, want %v", row.name, err, row.want)
        }
        if got := read(place); got != old || !slices.Equal(names(folder), []string{"place"}) {
          t.Errorf("%s: the place holds %q beside %q", row.name, got, names(folder))
        }
      }
      if err := operation(folder, func(file *os.File) error {
        if got := read(place); got != old || len(names(folder)) != 2 {
          t.Errorf("while writing, the place holds %q beside %q", got, names(folder))
        }
        return whole([]byte(next))(file)
      }); err != nil {
        t.Fatal(err)
      }
      if got := read(place); got != next || !slices.Equal(names(folder), []string{"place"}) {
        t.Errorf("the place holds %q beside %q", got, names(folder))
      }

      blocked := t.TempDir()
      if err := os.MkdirAll(filepath.Join(blocked, "place", "child"), 0o700); err != nil {
        t.Fatal(err)
      }
      if err := operation(blocked, whole([]byte(next))); err == nil || !slices.Equal(names(blocked), []string{"place"}) {
        t.Errorf("a folder at the place: %v, beside %q", err, names(blocked))
      }
      if err := operation(filepath.Join(folder, "missing"), whole([]byte(next))); !errors.Is(err, fs.ErrNotExist) {
        t.Errorf("a missing folder: %v", err)
      }
    })
  }

  for name, want := range map[string]string{"Replace": next, "ReplaceIn": old} {
    folder := t.TempDir()
    put(filepath.Join(folder, "place"), old)
    put(filepath.Join(folder, "place.next"), "left by a killed process, longer than the new file")
    err := operations[name](folder, whole([]byte(next)))
    if got := read(filepath.Join(folder, "place")); got != want || errors.Is(err, fs.ErrExist) != (want == old) {
      t.Errorf("%s over an abandoned file: %q, %v", name, got, err)
    }
  }
}

// TestAPublishedFileHasTheAskedPermissions verifies who may read a published
// file.
//
// An answer about private source text must not become readable for others, and an
// edited source file must keep the bits that it had.
//
//  1. Publish by Write and by WriteMode with several modes over one file.
//  2. Compare the bytes, and on POSIX the permission bits.
//
// @evidence contracts/testing.md#behavioral-verification Both operations publish a real file whose mode is read back.
// @evidence contracts/testing.md#independent-expectations Each mode is written out. Bits for the group and for others would fall to a usual mask.
// @evidence contracts/testing.md#distinguishing-cases The default, bits for others and the bits of a program follow each other at one place, and the default comes again after them.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over a temporary folder. Windows keeps no bits for the group and for others, so only the bytes are compared there.
func TestAPublishedFileHasTheAskedPermissions(t *testing.T) {
  path := filepath.Join(t.TempDir(), "place")
  for _, row := range []struct {
    name  string
    write func(data []byte) error
    want  fs.FileMode
  }{
    {"Write", func(data []byte) error { return Write(path, data) }, 0o600},
    {"group and others", func(data []byte) error { return WriteMode(path, data, 0o666) }, 0o666},
    {"program", func(data []byte) error { return WriteMode(path, data, 0o755) }, 0o755},
    {"Write again", func(data []byte) error { return Write(path, data) }, 0o600},
  } {
    if err := row.write([]byte(row.name)); err != nil {
      t.Fatalf("%s: %v", row.name, err)
    }
    data, err := os.ReadFile(path)
    if err != nil || string(data) != row.name {
      t.Errorf("%s: %q, %v", row.name, data, err)
    }
    info, err := os.Stat(path)
    if err != nil {
      t.Fatal(err)
    }
    if runtime.GOOS != "windows" && info.Mode().Perm() != row.want {
      t.Errorf("%s: mode %v, want %v", row.name, info.Mode().Perm(), row.want)
    }
  }
}
