package linthost

import (
  "path"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// respelledSources asks, for the sources of one report, whether a load would
// give any of them another name, because the file or a folder of it was renamed
// in letter case alone. Where the filesystem ignores the case, the old name
// still finds the file with the same text, while rules, config patterns and
// messages read the name (samchon/ttsc#3689).
//
// The names come from the folders' listings, as the file selection reads them.
// macOS resolves a path without correcting its letter case. A listing serves
// every reported file of its folder and ends with the report.
type respelledSources struct {
  program *program
  disk    vfs.FS
  folders map[shimtspath.RootedPath]map[string]struct{}
  // roots holds the selected files as the config's selection spells them.
  roots map[shimtspath.PathKey]shimtspath.RootedFilePath
  // selection is whether the config selects the same names as before, once a
  // source needed the answer.
  selection *bool
}

func newRespelledSources(p *program) *respelledSources {
  return &respelledSources{program: p, disk: p.sourceDisk(), folders: map[shimtspath.RootedPath]map[string]struct{}{}}
}

// has reports whether a load would name file otherwise.
//
// An import can lend its spelling to a source that the config selected by the
// stored name, so both names count. Only a name that the disk spells otherwise
// needs the file selection again: an import or a "files" entry that spells a
// source its own way does so in every load.
func (r *respelledSources) has(file *shimast.SourceFile) bool {
  p := r.program
  if p.tsProgram.UseCaseSensitiveFileNames() {
    return false
  }
  name := file.FileName()
  if !r.storedOtherwise(name) {
    // The compiler records a source it met under two names as a duplicate.
    if len(p.tsProgram.DuplicateSourceFiles()) == 0 {
      return false
    }
    root, selected := r.selected(file)
    if !selected || root == name || !r.storedOtherwise(root) {
      return false
    }
  }
  current := p.compilerHostFS()
  if r.selection == nil {
    same := slices.Equal(p.parsed.FileNames(), p.parsed.ReloadFileNamesOfParsedCommandLine(current).FileNames())
    r.selection = &same
  }
  if !*r.selection {
    return true
  }
  if p.lookups != nil {
    // A package link leads to the physical name of the file.
    base := name.BaseName()
    return p.lookups.moved(current, func(asked string) bool {
      return strings.EqualFold(path.Base(asked), base)
    })
  }
  // Without the lookups of the load, only a selected file is known to stand.
  _, selected := r.selected(file)
  return !selected
}

// selected returns the name under which the config selected file.
func (r *respelledSources) selected(file *shimast.SourceFile) (shimtspath.RootedFilePath, bool) {
  if r.roots == nil {
    names := r.program.parsed.FileNames()
    r.roots = make(map[shimtspath.PathKey]shimtspath.RootedFilePath, len(names))
    for _, name := range names {
      r.roots[shimcompiler.ProgramPathKey(r.program.tsProgram, name)] = name
    }
  }
  name, ok := r.roots[file.PathKey()]
  return name, ok
}

// storedOtherwise reports whether a folder lists name, or a folder of it, in
// another letter case alone. The project folder and those above it have the
// spelling that the caller gave them, whatever the disk says.
func (r *respelledSources) storedOtherwise(name shimtspath.RootedFilePath) bool {
  project := strings.TrimSuffix(shimtspath.NormalizePath(r.program.cwd), "/") + "/"
  for current := name.AsPath(); !strings.HasPrefix(project, strings.TrimSuffix(string(current), "/")+"/"); {
    folder := current.Directory().AsPath()
    if folder == current {
      return false
    }
    entries := r.list(folder)
    base := current.BaseName()
    if _, stored := entries[base]; !stored {
      for entry := range entries {
        if strings.EqualFold(entry, base) {
          return true
        }
      }
    }
    current = folder
  }
  return false
}

func (r *respelledSources) list(folder shimtspath.RootedPath) map[string]struct{} {
  names, listed := r.folders[folder]
  if !listed {
    entries := r.disk.GetAccessibleEntries(shimtspath.RootedDirectoryPathFromPath(folder))
    names = make(map[string]struct{}, len(entries.Files)+len(entries.Directories))
    for _, kind := range [][]string{entries.Files, entries.Directories} {
      for _, name := range kind {
        names[name] = struct{}{}
      }
    }
    r.folders[folder] = names
  }
  return names
}
