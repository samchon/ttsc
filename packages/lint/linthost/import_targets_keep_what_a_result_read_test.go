package linthost

import (
  "io/fs"
  "os"
  "path/filepath"
  "strconv"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// listedEntry is one authored entry of a directory listing.
type listedEntry struct {
  fs.DirEntry
  name string
  mode fs.FileMode
}

func (e listedEntry) Name() string      { return e.name }
func (e listedEntry) Type() fs.FileMode { return e.mode }

// TestImportTargetsKeepWhatAResultRead verifies which names a directory listing
// decides alone, and which targets the index of a resident host drops.
//
//  1. Ask authored listings for a name they hold, one they lack and one the
//     filesystem may map to another entry.
//  2. Retain one of two targets. Remove the live one's file and
//     refresh. It becomes stale, and the other one's directory is gone.
//  3. Resolve one target again and a new one after a refresh that found no
//     change. Require one listing per directory (samchon/ttsc#2987).
//  4. Replace one reader, then release it without adding any new targets.
//
// @evidence contracts/testing.md#behavioral-verification The listing answers names, and the index resolves, retires and refreshes over real directories.
// @evidence contracts/testing.md#independent-expectations Windows drops a trailing dot or space and offers short names, and some filesystems ignore case or normal form, so such a name needs a question of its own.
// @evidence contracts/testing.md#distinguishing-cases An unreadable directory differs from an absent one, a live target from a dead one in another directory, and reader replacement from retirement.
// @evidence contracts/testing.md#execution-ownership Listings are authored in memory, so every system decides every name. Two directories on disk serve the index.
func TestImportTargetsKeepWhatAResultRead(t *testing.T) {
  entries := []fs.DirEntry{
    listedEntry{name: "Main.ts"},
    listedEntry{name: "folder", mode: fs.ModeDir},
    listedEntry{name: "link", mode: fs.ModeSymlink},
    listedEntry{name: "junction", mode: fs.ModeIrregular},
  }
  read := newDirectoryListing(entries, nil)
  for want, names := range map[entryKind][]string{
    entryFile:      {"Main.ts"},
    entryDirectory: {"folder"},
    entryMissing:   {"other.ts"},
    entryFollowed:  {"link", "junction", "main.ts", "other.", "other ", "OTHER~1", "a:b", "a/b", "a\\b", "\u00e9.ts"},
  } {
    for _, name := range names {
      if got := read.kind(name); got != want {
        t.Errorf("%q is %d in the listing, want %d", name, got, want)
      }
    }
  }
  for _, row := range []struct {
    name string
    err  error
    want entryKind
  }{
    {name: "empty", want: entryMissing},
    {name: "absent", err: fs.ErrNotExist, want: entryMissing},
    {name: "unreadable", err: fs.ErrPermission, want: entryFollowed},
  } {
    if got := newDirectoryListing(nil, row.err).kind("other."); got != row.want {
      t.Errorf("a name in an %s directory is %d, want %d", row.name, got, row.want)
    }
  }
  moved := append([]fs.DirEntry{listedEntry{name: "Main.ts", mode: fs.ModeDir}}, entries[1:]...)
  if newDirectoryListing(entries, nil).digest != read.digest || newDirectoryListing(moved, nil).digest == read.digest || newDirectoryListing(entries[1:], nil).digest == read.digest {
    t.Error("the digest must follow the names and kinds of the entries alone")
  }

  root := t.TempDir()
  live, dead := filepath.Join(root, "live", "one"), filepath.Join(root, "dead", "one")
  writeFile(t, live+".ts", "export {};\n")
  writeFile(t, dead+".ts", "export {};\n")
  index := newImportTargets()
  index.standalone = true
  kept, dropped := index.resolve(live), index.resolve(dead)
  if !kept.ok || !dropped.ok {
    t.Fatalf("targets = %+v and %+v, want two files", kept, dropped)
  }
  reader := cachedFileLint{observedIndex: index, observedTargets: []*importTarget{kept}}
  reader.countImports(1)
  // A failed lookup can share the retained parent or read a missing one.
  index.resolve(filepath.Join(filepath.Dir(live), "missing"))
  index.resolve(filepath.Join(root, "absent", "missing"))
  index.finishStandalone()
  if len(index.targets) != 1 || len(index.directories) != 1 || index.directories[filepath.Dir(live)] == nil {
    t.Fatalf("the cycle left %d targets and the directories %v", len(index.targets), index.directories)
  }
  if err := os.Remove(live + ".ts"); err != nil {
    t.Fatal(err)
  }
  index.refresh(1)
  if !kept.stale || index.version != 1 || index.resolve(live).ok {
    t.Errorf("a retained target did not follow its file: %+v at version %d", kept, index.version)
  }

  // The importers keep their object, with what now decides it.
  other := index.resolve(dead)
  other.followed = true
  before := index.work
  index.refresh(1)
  if index.resolve(dead) != other || other.followed || other.stale {
    t.Errorf("an equal answer kept %+v, want the object a listing decides", other)
  }
  // The refresh listed both directories, of which none changed. A target it
  // resolves again and one that is new find those listings.
  if index.resolve(filepath.Join(filepath.Dir(dead), "two")).ok {
    t.Error("an absent file is a target")
  }
  if listed, resolved := index.work.listings-before.listings, index.work.resolutions-before.resolutions; listed != len(index.directories) || listed != 2 || resolved != 2 {
    t.Errorf("a cycle listed directories %d times for %d of them and resolved %d targets, want 2 for 2 and 2", listed, len(index.directories), resolved)
  }

  reader.countImports(-1)
  reader.observedTargets = []*importTarget{other}
  reader.countImports(1)
  index.finishStandalone()
  reader.countImports(-1)
  reader.countImports(1)
  index.finishStandalone()
  if len(index.targets) != 1 || index.targets[dead] != other || len(index.directories) != 1 {
    t.Errorf("a replacement reader lost its answer or kept an unused directory")
  }
  reader.countImports(-1)
  index.finishStandalone()
  if len(index.targets) != 0 || len(index.directories) != 0 {
    t.Errorf("the final reader left %d targets and %d directories", len(index.targets), len(index.directories))
  }
}

// TestImportTargetsFollowTypeScriptOrder verifies the file an import path names
// among several candidates (#2417).
//
//  1. Put a file of every source extension beside a folder with an index file of
//     each. Resolve the name, remove the answer and repeat until none is left.
//  2. Resolve names that end in something like an extension.
//
// @evidence contracts/testing.md#behavioral-verification The index resolves over real directories.
// @evidence contracts/testing.md#independent-expectations The authored order is TypeScript's: sources before scripts and a file before a folder, and a script name stands for its source.
// @evidence contracts/testing.md#distinguishing-cases Removing one winner at a time gives every extension a turn, and an exact file, its source, a dotted name and a dotted folder each compete.
// @evidence contracts/testing.md#execution-ownership One temporary directory per table, without a Program.
func TestImportTargetsFollowTypeScriptOrder(t *testing.T) {
  root := t.TempDir()
  extensions := []string{".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs"}
  target := filepath.Join(root, "order", "x")
  var candidates []string
  for _, stem := range []string{target, filepath.Join(target, "index")} {
    for _, extension := range extensions {
      candidates = append(candidates, stem+extension)
      writeFile(t, stem+extension, "")
    }
  }
  for _, want := range candidates {
    if got := newImportTargets().resolve(target); !got.ok || got.path != want {
      t.Fatalf("the target is %q, want %q", got.path, want)
    }
    if err := os.Remove(want); err != nil {
      t.Fatal(err)
    }
  }
  if got := newImportTargets().resolve(target); got.ok {
    t.Fatalf("an empty folder names %q", got.path)
  }

  for i, row := range []struct {
    asked, want string
    files       []string
  }{
    {asked: "user.service", want: "user.service.ts", files: []string{"user.service.ts", "user.ts"}},
    {asked: "style.css", want: "style.css.ts", files: []string{"style.css.ts"}},
    {asked: "style.css", want: "style.css", files: []string{"style.css"}},
    {asked: "next.config", want: "next.config/index.ts", files: []string{"next.config/index.ts"}},
    {asked: "main.js", want: "main.ts", files: []string{"main.ts", "main.tsx", "main.d.ts", "main.js"}},
    {asked: "main.js", want: "main.tsx", files: []string{"main.tsx", "main.d.ts", "main.js"}},
    {asked: "main.js", want: "main.d.ts", files: []string{"main.d.ts", "main.js"}},
    {asked: "main.js", want: "main.js", files: []string{"main.js", "main.mts"}},
    {asked: "main.jsx", want: "main.tsx", files: []string{"main.ts", "main.tsx", "main.jsx"}},
    {asked: "main.jsx", want: "main.ts", files: []string{"main.ts", "main.d.ts", "main.jsx"}},
    {asked: "main.jsx", want: "main.d.ts", files: []string{"main.d.ts", "main.jsx"}},
    {asked: "main.mjs", want: "main.mts", files: []string{"main.mts", "main.d.mts", "main.mjs"}},
    {asked: "main.mjs", want: "main.d.mts", files: []string{"main.d.mts", "main.mjs"}},
    {asked: "main.cjs", want: "main.cts", files: []string{"main.cts", "main.d.cts", "main.cjs"}},
    {asked: "main.cjs", want: "main.d.cts", files: []string{"main.d.cts", "main.cjs"}},
    {asked: "main.mjs", files: []string{"main.ts", "main.js"}},
    {asked: "absent.js", files: []string{"main.ts"}},
  } {
    directory := filepath.Join(root, strconv.Itoa(i))
    for _, file := range row.files {
      writeFile(t, filepath.Join(directory, filepath.FromSlash(file)), "")
    }
    want := ""
    if row.want != "" {
      want = filepath.Join(directory, filepath.FromSlash(row.want))
    }
    if got := newImportTargets().resolve(filepath.Join(directory, row.asked)); got.ok != (want != "") || got.path != want {
      t.Errorf("%s among %v is %q, want %q", row.asked, row.files, got.path, want)
    }
  }
}

// TestProjectSourceChangesFollowPhysicalPaths verifies what a kept project
// result learns about its sources between two cycles.
//
// A folder link can move to another place with the same text. The rule read the
// old physical path, so its result cannot stand although no source changed.
//
//  1. Compare two source lists and their physical paths, row by row.
//  2. Require the replaced, entered and left files, or no comparison at all.
//
// @evidence contracts/testing.md#behavioral-verification The comparison decides over parsed source files.
// @evidence contracts/testing.md#independent-expectations Each row moves one file or one link by hand.
// @evidence contracts/testing.md#distinguishing-cases A moved link beside equal and beside changed sources, a replaced, an entered and a left file each differ from the unchanged list.
// @evidence contracts/testing.md#execution-ownership Sources exist in memory. A resident rule that keeps its results belongs to TestResidentProjectRulesKeepTheirResults.
func TestProjectSourceChangesFollowPhysicalPaths(t *testing.T) {
  parse := func(name string) *shimast.SourceFile {
    return parseTSFile(t, "/project/"+name, "export {};\n")
  }
  a, b, c, next := parse("a.ts"), parse("b.ts"), parse("c.ts"), parse("a.ts")
  name := func(file *shimast.SourceFile) string { return string(file.FileName()) }
  at := func(directory string) map[string]string {
    return map[string]string{name(b): directory + "/b.ts"}
  }
  source := func(file *shimast.SourceFile, physical string) []publicrule.ProjectSource {
    if physical == "" {
      physical = absoluteProjectPath("", name(file))
    }
    return []publicrule.ProjectSource{{FileName: name(file), PhysicalName: physical}}
  }
  for _, row := range []struct {
    name                      string
    before, after             []*shimast.SourceFile
    linkedBefore, linkedAfter map[string]string
    want                      publicrule.ProjectSourceChanges
    incomparable              bool
  }{
    {name: "nothing", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{a, b}, linkedBefore: at("/one"), linkedAfter: at("/one")},
    {name: "a moved link", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{a, b}, linkedBefore: at("/one"), linkedAfter: at("/two"), incomparable: true},
    {name: "a moved link beside an edit", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{next, b}, linkedBefore: at("/one"), linkedAfter: at("/two"), incomparable: true},
    {name: "a link that became a folder", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{next, b}, linkedBefore: at("/one"), incomparable: true},
    {name: "an edit", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{next, b}, linkedBefore: at("/one"), linkedAfter: at("/one"),
      want: publicrule.ProjectSourceChanges{Replaced: source(a, "")}},
    {name: "a new linked file", before: []*shimast.SourceFile{a}, after: []*shimast.SourceFile{a, b}, linkedAfter: at("/two"),
      want: publicrule.ProjectSourceChanges{Entered: source(b, "/two/b.ts")}},
    {name: "a linked file that left", before: []*shimast.SourceFile{a, b}, after: []*shimast.SourceFile{a, c}, linkedBefore: at("/one"),
      want: publicrule.ProjectSourceChanges{Entered: source(c, ""), Left: source(b, "/one/b.ts")}},
  } {
    changes, comparable := sourceChanges(row.before, row.after, row.linkedBefore, row.linkedAfter)
    if comparable == row.incomparable {
      t.Errorf("%s: comparable = %t", row.name, comparable)
    }
    if comparable && !(equalProjectSources(changes.Replaced, row.want.Replaced) && equalProjectSources(changes.Entered, row.want.Entered) && equalProjectSources(changes.Left, row.want.Left)) {
      t.Errorf("%s: changes = %+v, want %+v", row.name, changes, row.want)
    }
  }
}

func equalProjectSources(left, right []publicrule.ProjectSource) bool {
  if len(left) != len(right) {
    return false
  }
  for i := range left {
    if left[i] != right[i] {
      return false
    }
  }
  return true
}

// TestProjectInputReaderMergesWithoutHidingAConflict verifies that a check
// publishes the reads of a kept result only while both saw the same inputs.
//
//  1. Record one input in two readers and merge them, once per kind of record.
//  2. Require a complete proof for equal records and a withdrawn one for
//     another digest, another physical path or a reader already withdrawn.
//
// @evidence contracts/testing.md#behavioral-verification Two readers merge as a cycle merges the proof of a kept result.
// @evidence contracts/testing.md#independent-expectations A row changes one property of one record by hand.
// @evidence contracts/testing.md#distinguishing-cases File bytes, directory listings and link entries each differ by digest and by physical path, and equal records in separate allocations do not conflict.
// @evidence contracts/testing.md#execution-ownership Records are authored in memory, and no input is read.
func TestProjectInputReaderMergesWithoutHidingAConflict(t *testing.T) {
  input := filepath.Join(t.TempDir(), "input")
  records := map[string]func(r *projectInputReader, digest, physical string){
    "file": func(r *projectInputReader, digest, physical string) { r.record(input, &digest, &physical) },
    "directory": func(r *projectInputReader, digest, physical string) {
      r.directoryInputs[input] = nativeInputPredicate{Digest: digest, Realpath: &physical}
    },
    "link": func(r *projectInputReader, digest, physical string) {
      r.nativeInputs[input] = nativeInputPredicate{Digest: digest, Realpath: &physical}
    },
  }
  reader := func() *projectInputReader { return newProjectInputReader(newInputObservationFS(osvfs.FS())) }
  for kind, record := range records {
    for _, row := range []struct {
      name, digest, physical string
      withdrawn, conflict    bool
    }{
      {name: "the same input", digest: "one", physical: "/one"},
      {name: "other content", digest: "two", physical: "/one", conflict: true},
      {name: "another physical path", digest: "one", physical: "/two", conflict: true},
      {name: "a withdrawn proof", digest: "one", physical: "/one", withdrawn: true, conflict: true},
    } {
      into, from := reader(), reader()
      record(into, "one", "/one")
      record(from, row.digest, row.physical)
      if row.withdrawn {
        from.Unavailable()
      }
      into.mergeFrom(from)
      if into.incomplete != row.conflict {
        t.Errorf("%s of a %s: withdrawn = %t, want %t", row.name, kind, into.incomplete, row.conflict)
      }
    }
    into, from := reader(), reader()
    record(from, "one", "/one")
    into.mergeFrom(from)
    into.mergeFrom(nil)
    if into.incomplete || len(into.inputs)+len(into.directoryInputs)+len(into.nativeInputs) != 1 {
      t.Errorf("a new %s: withdrawn = %t with %d records, want one", kind, into.incomplete, len(into.inputs)+len(into.directoryInputs)+len(into.nativeInputs))
    }
  }
}
