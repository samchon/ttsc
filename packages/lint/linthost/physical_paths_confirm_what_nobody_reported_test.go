package linthost

import (
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"
)

// TestPhysicalPathsConfirmWhatNobodyReported verifies that a borrowed check
// without a report of the changes keeps its path index, and that the index then
// answers as a new one would (#2981).
//
// Such a check once resolved every directory of the Program again, and a host
// that never reports paid for it in every edit.
//
//  1. Resolve the files of two directories, then follow an unknown change after
//     none, after a removed file and after a replaced directory.
//  2. Replace each level above the files by a link, move the link, and put a
//     directory back.
//  3. Rename a file and a directory in letter case alone.
//  4. Report an edited note, and require one question about its name alone.
//  5. Replace a file by a link, unreported and then reported by another path of
//     its directory, which the Program does not know at first and then does.
//
// @evidence contracts/testing.md#behavioral-verification The state's own index answers the files of a temporary tree after each change.
// @evidence contracts/testing.md#independent-expectations The fixture chooses each physical path. The counts follow from its two directories, of which an unchanged one is listed and a moved one resolved.
// @evidence contracts/testing.md#distinguishing-cases A link that appears, moves and vanishes at every level, a replaced directory, a changed letter case, an edited note, a missing file, and a file that became a link.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls; the cases that need a file link are left out where the system does not permit one.
func TestPhysicalPathsConfirmWhatNobodyReported(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  outer, first, second := filepath.Join(root, "outer"), filepath.Join(root, "first"), filepath.Join(root, "second")
  inner := filepath.Join(outer, "inner")
  leaf, beside := filepath.Join(inner, "leaf"), filepath.Join(root, "beside")
  file, sibling, other := filepath.Join(leaf, "a.ts"), filepath.Join(leaf, "b.ts"), filepath.Join(beside, "a.ts")
  files := []string{file, sibling, other}
  fill := func(base string) {
    t.Helper()
    for _, name := range []string{"a.ts", "b.ts"} {
      writeFile(t, filepath.Join(base, "inner", "leaf", name), "export {};\n")
    }
  }
  for _, base := range []string{outer, first, second} {
    fill(base)
  }
  writeFile(t, other, "export {};\n")
  must := func(err error) {
    t.Helper()
    if err != nil {
      t.Fatal(err)
    }
  }
  moved := func(from, to string) func(string) string {
    return func(file string) string {
      if rest, ok := strings.CutPrefix(file, from); ok {
        return to + rest
      }
      return file
    }
  }
  itself := func(file string) string { return file }

  state := &LoadedProgramCheckState{}
  var before physicalPathWork
  check := func(step string, complete bool, changed []string, physical func(string) string, directories, listings int) {
    t.Helper()
    index := state.followPhysicalPaths(complete, changed)
    index.prepare(files, 4)
    for _, file := range files {
      if got, want := index.resolve(file), physical(file); got != want || got != realProjectPath(file) {
        t.Fatalf("%s: %s resolved to %s, want %s", step, file, got, want)
      }
    }
    if got := index.work.directories - before.directories; got != directories {
      t.Fatalf("%s resolved %d directories, want %d", step, got, directories)
    }
    if got := index.work.listings - before.listings; got != listings {
      t.Fatalf("%s listed %d kept directories, want %d", step, got, listings)
    }
    before = index.work
  }
  unknown := func(step string, physical func(string) string, directories, listings int) {
    t.Helper()
    check(step, false, nil, physical, directories, listings)
  }

  unknown("the first check", itself, 2, 0)
  unknown("no change", itself, 0, 2)
  // Every directory above leaf, leaf itself and beside.
  components := 2
  for directory := leaf; directory != filepath.Dir(directory); directory = filepath.Dir(directory) {
    components++
  }
  if got := state.physicalPaths.work.components; got != components {
    t.Fatalf("no change looked at %d path components, want %d", got, components)
  }
  must(os.Remove(sibling))
  unknown("a removed file", itself, 0, 2)
  must(os.RemoveAll(leaf))
  fill(outer)
  unknown("a replaced directory", itself, 0, 2)

  for _, level := range []string{outer, inner, leaf} {
    t.Cleanup(func() { _ = os.Remove(level) })
    below := strings.TrimPrefix(level, outer)
    must(os.RemoveAll(level))
    linkWorkspaceDirectory(t, level, first+below)
    unknown("a link at "+level, moved(outer, first), 1, 1)
    must(os.Remove(level))
    linkWorkspaceDirectory(t, level, second+below)
    unknown("a moved link at "+level, moved(outer, second), 1, 1)
    must(os.Remove(level))
    fill(outer)
    unknown("a directory again at "+level, itself, 1, 1)
    unknown("no change after "+level, itself, 0, 2)
  }

  // Only Windows answers with the letter case of the entry.
  renamed := func(from, to string) (physical func(string) string, directories int) {
    must(os.Rename(from, to))
    if runtime.GOOS == "windows" {
      return moved(from, to), 1
    }
    return itself, 0
  }
  upperFile, upperLeaf, upperOuter := filepath.Join(leaf, "A.ts"), filepath.Join(inner, "Leaf"), filepath.Join(root, "Outer")
  physical, _ := renamed(file, upperFile)
  unknown("a file in another letter case", physical, 0, 2)
  must(os.Rename(upperFile, file))
  physical, directories := renamed(leaf, upperLeaf)
  unknown("a directory in another letter case", physical, directories, 2-directories)
  must(os.Rename(upperLeaf, leaf))
  unknown("the directory as it was", itself, directories, 2-directories)
  physical, directories = renamed(outer, upperOuter)
  check("a reported directory in another letter case", true, []string{upperOuter}, physical, directories, 0)
  must(os.Rename(upperOuter, outer))
  // The old name covers the files, so their directory is listed again.
  check("the reported directory as it was", true, []string{outer}, itself, directories, 1-directories)

  notes := filepath.Join(root, "notes.md")
  writeFile(t, notes, "An edited note.\n")
  work := state.physicalPaths.work
  check("an edited note", true, []string{notes}, itself, 0, 0)
  work.names++
  if got := state.physicalPaths.work; got != work {
    t.Fatalf("an edited note took the path questions %+v, want %+v", got, work)
  }

  must(os.Remove(file))
  if err := os.Symlink(other, file); err != nil {
    t.Logf("file links are not permitted here: %v", err)
    return
  }
  unknown("a linked file", moved(file, other), 0, 2)
  must(os.Remove(file))
  fill(outer)
  unknown("the file as it was", itself, 0, 2)
  alias := filepath.Join(root, "alias")
  linkWorkspaceDirectory(t, alias, leaf)
  t.Cleanup(func() { _ = os.Remove(alias) })
  must(os.Remove(file))
  must(os.Symlink(other, file))
  aliased := filepath.Join(alias, "a.ts")
  check("a linked file by another path", true, []string{aliased}, moved(file, other), 0, 2)

  must(os.Remove(file))
  fill(outer)
  files = append(files, aliased)
  unknown("both paths of a directory", moved(alias, leaf), 1, 2)
  must(os.Remove(file))
  must(os.Symlink(other, file))
  check("a linked file named by one of its paths", true, []string{aliased}, func(file string) string {
    if filepath.Base(file) == filepath.Base(other) {
      return other
    }
    return file
  }, 0, 0)
}
