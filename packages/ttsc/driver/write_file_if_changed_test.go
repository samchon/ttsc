package driver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
  "time"
)

// TestWriteFileWithWatchMode verifies the watch writer's disk effects and
// fallback against the ordinary writer.
//
// Verifies that only an existing, byte-identical regular file is preserved.
// 1. Write missing and changed outputs in watch mode and read their bytes.
// 2. Mark identical outputs with an old timestamp and compare watch and normal writes.
// 3. Compare an output that was replaced before or after it was opened.
// 4. Exercise blocked parents, read-only outputs and a symlink against normal writes.
//
// @evidence contracts/testing.md#behavioral-verification The direct disk writer creates and changes real files, preserves an unchanged watch output's timestamp and mode, and still reports native write failures.
// @evidence contracts/testing.md#independent-expectations Authored literal bytes and a fixed old timestamp establish the expected output independently of the writer; normal mode on an equivalent file is the permission/error reference.
// @evidence contracts/testing.md#distinguishing-cases Missing, empty, unchanged, changed same-size, one that differs only past the comparison's first block, blocked-parent, read-only and symlink outputs separate the skip predicate from writes and error fallback. Compiler emitted-file accounting belongs to its owning host test.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the driver writer with explicit watch mode on temporary native files; no compiler, child host or process environment mutation is required.
func TestWriteFileWithWatchMode(t *testing.T) {
  old := time.Date(2001, time.January, 1, 0, 0, 0, 0, time.UTC)

  t.Run("missing and changed", func(t *testing.T) {
    file := filepath.Join(t.TempDir(), "nested", "out.js")
    if err := writeFileWithWatchMode(file, "first", true); err != nil {
      t.Fatal(err)
    }
    if err := writeFileWithWatchMode(file, "other", true); err != nil {
      t.Fatal(err)
    }
    data, err := os.ReadFile(file)
    if err != nil || string(data) != "other" {
      t.Fatalf("changed output = %q, %v", data, err)
    }
    if err := writeFileWithWatchMode(file, "", true); err != nil {
      t.Fatal(err)
    }
    data, err = os.ReadFile(file)
    if err != nil || len(data) != 0 {
      t.Fatalf("empty output = %q, %v", data, err)
    }
    if err := os.Chtimes(file, old, old); err != nil {
      t.Fatal(err)
    }
    if err := writeFileWithWatchMode(file, "", true); err != nil {
      t.Fatal(err)
    }
    info, err := os.Stat(file)
    if err != nil || !info.ModTime().Equal(old) {
      t.Fatalf("empty output was rewritten: %v, %v", info, err)
    }
  })

  t.Run("identical watch and ordinary output", func(t *testing.T) {
    root := t.TempDir()
    watch := filepath.Join(root, "watch.js")
    normal := filepath.Join(root, "normal.js")
    for _, file := range []string{watch, normal} {
      if err := os.WriteFile(file, []byte("same"), 0o600); err != nil {
        t.Fatal(err)
      }
      if err := os.Chtimes(file, old, old); err != nil {
        t.Fatal(err)
      }
    }
    before, err := os.Stat(watch)
    if err != nil {
      t.Fatal(err)
    }
    if err := writeFileWithWatchMode(watch, "same", true); err != nil {
      t.Fatal(err)
    }
    after, err := os.Stat(watch)
    if err != nil {
      t.Fatal(err)
    }
    if !after.ModTime().Equal(before.ModTime()) || after.Mode() != before.Mode() {
      t.Fatalf("unchanged watch metadata changed: before=%v after=%v", before, after)
    }
    if err := writeFileWithWatchMode(normal, "same", false); err != nil {
      t.Fatal(err)
    }
    normalAfter, err := os.Stat(normal)
    if err != nil {
      t.Fatal(err)
    }
    if normalAfter.ModTime().Equal(old) {
      t.Fatal("ordinary identical output was not rewritten")
    }
  })

  t.Run("longer than one comparison", func(t *testing.T) {
    file := filepath.Join(t.TempDir(), "long.js")
    text := strings.Repeat("a", 40*1024)
    changed := text[:len(text)-1] + "b"
    for _, step := range []struct {
      text    string
      written bool
    }{{text, false}, {changed, true}, {changed, false}} {
      if _, err := os.Stat(file); err != nil {
        if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
          t.Fatal(err)
        }
      }
      if err := os.Chtimes(file, old, old); err != nil {
        t.Fatal(err)
      }
      if err := writeFileWithWatchMode(file, step.text, true); err != nil {
        t.Fatal(err)
      }
      data, err := os.ReadFile(file)
      if err != nil {
        t.Fatal(err)
      }
      info, err := os.Stat(file)
      if err != nil {
        t.Fatal(err)
      }
      if string(data) != step.text || info.ModTime().Equal(old) == step.written {
        t.Fatalf("long output ending in %q: holds the text %v, modified %v, want written %v", step.text[len(step.text)-1:], string(data) == step.text, info.ModTime(), step.written)
      }
    }
  })

  // Two equal files stand for the output before and after another process put a
  // new one in its place while it was compared.
  t.Run("replaced while compared", func(t *testing.T) {
    root := t.TempDir()
    first, second := filepath.Join(root, "first.js"), filepath.Join(root, "second.js")
    infos := map[string]os.FileInfo{}
    for _, file := range []string{first, second} {
      if err := os.WriteFile(file, []byte("same"), 0o600); err != nil {
        t.Fatal(err)
      }
      if err := os.Chtimes(file, old, old); err != nil {
        t.Fatal(err)
      }
      info, err := os.Lstat(file)
      if err != nil {
        t.Fatal(err)
      }
      infos[file] = info
    }
    for _, row := range []struct {
      name, before, after string
      same                bool
    }{
      {"never", first, first, true},
      {"before it was opened", second, first, false},
      {"after it was opened", first, second, false},
      {"by nothing", first, filepath.Join(root, "absent.js"), false},
    } {
      file, err := os.Open(first)
      if err != nil {
        t.Fatal(err)
      }
      same := matchesOpenRegularOutput(file, row.after, infos[row.before], "same")
      if err := file.Close(); err != nil {
        t.Fatal(err)
      }
      if same != row.same {
        t.Errorf("replaced %s: unchanged %v", row.name, same)
      }
    }
  })

  t.Run("blocked parent", func(t *testing.T) {
    parent := filepath.Join(t.TempDir(), "parent")
    if err := os.WriteFile(parent, []byte("file"), 0o600); err != nil {
      t.Fatal(err)
    }
    if err := writeFileWithWatchMode(filepath.Join(parent, "out.js"), "x", true); err == nil {
      t.Fatal("watch writer accepted a blocked parent")
    }
  })

  t.Run("read-only output", func(t *testing.T) {
    root := t.TempDir()
    watch := filepath.Join(root, "watch.js")
    normal := filepath.Join(root, "normal.js")
    for _, file := range []string{watch, normal} {
      if err := os.WriteFile(file, []byte("same"), 0o600); err != nil {
        t.Fatal(err)
      }
      if err := os.Chmod(file, 0o400); err != nil {
        t.Fatal(err)
      }
    }
    watchErr := writeFileWithWatchMode(watch, "same", true)
    normalErr := writeFileWithWatchMode(normal, "same", false)
    if (watchErr == nil) != (normalErr == nil) {
      t.Fatalf("read-only write error differs: watch=%v normal=%v", watchErr, normalErr)
    }
  })

  t.Run("symlink output", func(t *testing.T) {
    root := t.TempDir()
    target := filepath.Join(root, "target.js")
    link := filepath.Join(root, "link.js")
    if err := os.WriteFile(target, []byte("same"), 0o600); err != nil {
      t.Fatal(err)
    }
    if err := os.Symlink(target, link); err != nil {
      t.Skipf("symlink unavailable: %v", err)
    }
    if err := os.Chtimes(target, old, old); err != nil {
      t.Fatal(err)
    }
    if err := writeFileWithWatchMode(link, "same", true); err != nil {
      t.Fatal(err)
    }
    info, err := os.Lstat(link)
    if err != nil || info.Mode()&os.ModeSymlink == 0 {
      t.Fatalf("output symlink was replaced: %v, %v", info, err)
    }
    targetInfo, err := os.Stat(target)
    if err != nil || targetInfo.ModTime().Equal(old) {
      t.Fatalf("symlink target was not rewritten: %v, %v", targetInfo, err)
    }
  })
}
