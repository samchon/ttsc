package lspserver

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestLSPWorkspaceMetadataFollowsTheObservedEntry verifies a workspace
// observation holds for the very entry it was taken from, and for nothing that
// later takes its place.
//
// The launcher sends each observation once. A native host that refuses an
// unchanged one ends every session at its start, and one that compares only
// names or times keeps a session whose plugin selection changed.
//
//  1. Observe a file, a directory link as a link and as a directory, and on
//     POSIX a path that leaves a linked directory through "..": all hold.
//     Change one observed value of the file at a time: each is refused.
//  2. Replace the file under identical bytes and modification time: refused.
//  3. Rename the directory and retarget its link: the physical spelling
//     refuses it, and the directory's own metadata still holds.
//
// @evidence contracts/testing.md#behavioral-verification The native selection inputs admit wire observations and answer each entry's current state before and after real filesystem changes.
// @evidence contracts/testing.md#independent-expectations The wire is written from the operating system's own metadata, and whether an entry was replaced, renamed or retargeted follows from the authored steps.
// @evidence contracts/testing.md#distinguishing-cases Ordinary files compare identity. A Windows junction or POSIX directory link compares its leaf and its physical directory spelling separately. POSIX preserves link traversal before a lexical parent component.
// @evidence contracts/testing.md#execution-ownership In-process Go unit over its own files. The end-to-end server sessions, which stay open only while the launcher's real Node observations hold, own the agreement between the two runtimes.
func TestLSPWorkspaceMetadataFollowsTheObservedEntry(t *testing.T) {
  root := t.TempDir()
  physicalRoot, err := filepath.EvalSymlinks(root)
  if err != nil {
    t.Fatal(err)
  }
  must := func(err error) {
    t.Helper()
    if err != nil {
      t.Fatal(err)
    }
  }
  link := func(target, path string) {
    t.Helper()
    if runtime.GOOS == "windows" {
      must(windowsjunction.Create(path, target))
      return
    }
    must(os.Symlink(target, path))
  }
  file, alias := filepath.Join(root, "workspace"), filepath.Join(root, "alias")
  must(os.WriteFile(file, []byte("bytes"), 0o600))
  must(os.Mkdir(filepath.Join(root, "target"), 0o755))
  link(filepath.Join(root, "target"), alias)
  wire := []NativePluginWorkspaceFile{
    observeWorkspaceFile(t, file, "stat", ""),
    observeWorkspaceFile(t, alias, "link", ""),
    observeWorkspaceFile(t, alias, "directory", filepath.Join(physicalRoot, "target")),
  }
  if runtime.GOOS != "windows" {
    must(os.MkdirAll(filepath.Join(root, "first", "directory"), 0o755))
    must(os.MkdirAll(filepath.Join(root, "second", "directory"), 0o755))
    must(os.Mkdir(filepath.Join(root, "first", "configuration"), 0o755))
    must(os.Symlink(filepath.Join(root, "first", "directory"), filepath.Join(root, "parent")))
    wire = append(wire, observeWorkspaceFile(t, root+"/parent/../configuration", "directory",
      filepath.Join(physicalRoot, "first", "configuration")))
  }
  selection, err := newPluginSelectionInputs(NativePluginSelectionInputs{WorkspaceFiles: wire})
  must(err)
  for _, input := range selection.workspaceFiles {
    if !input.current() {
      t.Fatalf("unchanged %s metadata differs: %#v", input.Kind, input.NativePluginWorkspaceFile)
    }
  }

  // A reused inode with equal times leaves only the text of the link to differ.
  retargeted := selection.workspaceFiles[1]
  retargeted.target += "-other"
  if retargeted.current() {
    t.Error("a link with another target passed the previous proof")
  }

  absent, directoryMode := filepath.Join(root, "absent"), uint32(0o040666)
  for name, row := range map[string]struct {
    change  func(*NativePluginWorkspaceFile)
    path    string
    current bool
  }{
    "another type":       {change: func(entry *NativePluginWorkspaceFile) { entry.Mode = &directoryMode }},
    "another device":     {change: func(entry *NativePluginWorkspaceFile) { entry.Device += "1" }},
    "another inode":      {change: func(entry *NativePluginWorkspaceFile) { entry.Inode += "1" }},
    "another size":       {change: func(entry *NativePluginWorkspaceFile) { entry.Size += "1" }},
    "another write time": {change: func(entry *NativePluginWorkspaceFile) { entry.Modified += "1" }},
    "another change":     {change: func(entry *NativePluginWorkspaceFile) { entry.Changed += "1" }},
    "no times":           {change: func(entry *NativePluginWorkspaceFile) { entry.Modified, entry.Changed = "", "" }, current: true},
    "appeared":           {change: func(entry *NativePluginWorkspaceFile) { *entry = NativePluginWorkspaceFile{Kind: "stat"} }},
    "disappeared":        {path: absent},
    "still absent":       {path: absent, change: func(entry *NativePluginWorkspaceFile) { *entry = NativePluginWorkspaceFile{Kind: "stat"} }, current: true},
    "still no directory": {change: func(entry *NativePluginWorkspaceFile) { *entry = NativePluginWorkspaceFile{Kind: "directory"} }, current: true},
  } {
    entry := selection.workspaceFiles[0]
    if row.change != nil {
      row.change(&entry.NativePluginWorkspaceFile)
    }
    if row.path != "" {
      entry.location = row.path
    }
    if entry.current() != row.current {
      t.Errorf("%s: the entry is current: want %v", name, row.current)
    }
  }

  if runtime.GOOS != "windows" {
    owned := selection.workspaceFiles[2]
    owned.Owner = "another"
    if owned.current() {
      t.Error("a directory of another owner passed the previous proof")
    }
  }

  info, err := os.Stat(file)
  must(err)
  must(os.Rename(file, filepath.Join(root, "previous")))
  must(os.WriteFile(file, []byte("bytes"), info.Mode().Perm()))
  must(os.Chtimes(file, info.ModTime(), info.ModTime()))
  if selection.current() {
    t.Fatal("the replacement passed the previous workspace proof")
  }

  must(os.Rename(filepath.Join(root, "target"), filepath.Join(root, "renamed")))
  must(os.Remove(alias))
  link(filepath.Join(root, "renamed"), alias)
  directory := selection.workspaceFiles[2]
  if directory.current() {
    t.Fatal("a new physical spelling passed the original directory proof")
  }
  directory.physical = ""
  if !directory.current() {
    t.Fatal("a rename of the original directory did not preserve its metadata")
  }
  if runtime.GOOS == "windows" {
    return
  }
  input := selection.workspaceFiles[3]
  if !input.current() {
    t.Fatal("the unchanged lexical alias no longer resolves")
  }
  parent := filepath.Join(root, "parent")
  must(os.Remove(parent))
  must(os.Rename(filepath.Join(root, "first", "configuration"), filepath.Join(root, "second", "configuration")))
  must(os.Symlink(filepath.Join(root, "second", "directory"), parent))
  if input.current() {
    t.Fatal("retargeting before a parent component kept the old proof")
  }
  input.physical = ""
  if !input.current() {
    t.Fatal("retargeting before a parent component did not preserve the directory's metadata")
  }
}
