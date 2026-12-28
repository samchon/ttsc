package linthost

import (
  "errors"
  "fmt"
  "io/fs"
  "os"
  "path/filepath"
  "slices"
  "strings"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/configloader"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
)

// commandCopy is the temporary copy of a project for a fix or format command
// with a rule that can read the document from disk.
//
// The project lies below directory at the path it has on its volume. A relative
// path that leaves the project, such as the `extends` of a package in a
// monorepo, then names a path below directory where nothing was copied, and
// commandCopyFS reads the original of that path.
type commandCopy struct {
  // directory is the temporary folder this copy owns.
  directory string
  // root is the copied project, and project is its original.
  root, project string
}

// copyCommandProject copies the project at cwd below the first of temporaries
// that lies outside it, or below the installation's own folder. It counts the
// copied files in work. The caller removes the copy.
func copyCommandProject(cwd string, temporaries []string, work *lspCommandWork) (*commandCopy, error) {
  project := realProjectPath(cwd)
  config := filepath.Join(project, "tsconfig.json")
  base := ""
  for _, temporary := range temporaries {
    if base = configloaderscratch.PrivateTempBase(config, temporary); base != "" {
      break
    }
  }
  if base == "" {
    // The copy skips node_modules, so the installation's private directory
    // cannot receive a copy of itself.
    base = configloaderscratch.InstallationTemp(config)
  }
  if base == "" {
    return nil, fmt.Errorf("@ttsc/lint: no private LSP workspace outside %s", cwd)
  }
  directory, err := configloaderscratch.CreateOwnedTempDir(base, "ttsc-lint-lsp-")
  if err != nil {
    return nil, fmt.Errorf("@ttsc/lint: create LSP temp workspace: %w", err)
  }
  copied := &commandCopy{directory: realProjectPath(directory), project: project}
  copied.root = copied.place(project)
  if err = os.MkdirAll(copied.root, 0o700); err == nil {
    err = copyProjectTree(project, copied.root, work)
  }
  if err == nil {
    err = configloader.LinkModules(copied.root, project)
  }
  if err != nil {
    copied.remove()
    return nil, fmt.Errorf("@ttsc/lint: copy LSP workspace: %w", err)
  }
  return copied, nil
}

func (c *commandCopy) remove() {
  _ = os.RemoveAll(c.directory)
}

// place returns the path below directory that stands for a physical path. One on
// another volume stands for itself, because no relative path leads there.
func (c *commandCopy) place(physical string) string {
  volume := filepath.VolumeName(physical)
  if !strings.EqualFold(volume, filepath.VolumeName(c.project)) {
    return physical
  }
  return filepath.Join(c.directory, physical[len(volume):])
}

// path returns the path below directory that stands for a path of the command,
// whose working directory is cwd. A path in the project keeps its logical name,
// because the copy holds a link inside the project as the directory it names
// (samchon/ttsc#614). Only a path that shares no prefix with cwd, such as one
// beside a Windows 8.3 cwd, is resolved first.
func (c *commandCopy) path(cwd string, path string) string {
  if rel, ok := projectRelativePath(cwd, path); ok {
    return filepath.Join(c.root, rel)
  }
  return c.place(realProjectPath(path))
}

// rules returns the rules of the project for its copy: the patterns of every
// config file count from the place of its directory. The configs are not
// evaluated again, since one above the project is not in the copy.
func (c *commandCopy) rules(rules RuleResolver) RuleResolver {
  bound, _ := rules.(boundProjectRuleResolver)
  store, ok := bound.RuleResolver.(*ConfigStore)
  if !ok {
    return rules
  }
  placed := *store
  placed.entries = slices.Clone(store.entries)
  for index := range placed.entries {
    placed.entries[index].BaseDir = c.place(realProjectPath(placed.entries[index].BaseDir))
  }
  bound.RuleResolver = &placed
  return bound
}

// commandCopyFS is the file system of a copied project. Below the directory of
// the copy and outside of the copied project it reads the originals.
type commandCopyFS struct {
  vfs.FS
  // All three are normalized with forward slashes.
  directory, root, volume string
}

func (c *commandCopy) files(inner vfs.FS) vfs.FS {
  return commandCopyFS{
    FS:        inner,
    directory: shimtspath.NormalizePath(c.directory),
    root:      shimtspath.NormalizePath(c.root),
    volume:    filepath.ToSlash(filepath.VolumeName(c.project)),
  }
}

// original returns the path that is read for path.
func (f commandCopyFS) original(path string) string {
  if path == f.root || strings.HasPrefix(path, f.root+"/") {
    return path
  }
  if path == f.directory {
    return f.volume + "/"
  }
  if rest, below := strings.CutPrefix(path, f.directory+"/"); below {
    return f.volume + "/" + rest
  }
  return path
}

func (f commandCopyFS) FileExists(path shimtspath.RootedFilePath) bool {
  return f.FS.FileExists(shimtspath.RootedFilePath(f.original(string(path))))
}

func (f commandCopyFS) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  return f.FS.ReadFile(shimtspath.RootedFilePath(f.original(string(path))))
}

func (f commandCopyFS) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  return f.FS.DirectoryExists(shimtspath.RootedDirectoryPath(f.original(string(path))))
}

func (f commandCopyFS) GetAccessibleEntries(path shimtspath.RootedDirectoryPath) vfs.Entries {
  return f.FS.GetAccessibleEntries(shimtspath.RootedDirectoryPath(f.original(string(path))))
}

func (f commandCopyFS) Stat(path shimtspath.RootedPath) vfs.FileInfo {
  return f.FS.Stat(shimtspath.RootedPath(f.original(string(path))))
}

func (f commandCopyFS) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  return f.FS.Realpath(shimtspath.RootedPath(f.original(string(path))))
}

// copyProjectTree copies the files below src into the directory dst.
//
// What cannot be read is left out, because the compiler reads nothing from it
// either: a link without a target, as an editor leaves beside an unsaved
// document, a file removed during the walk, or a directory of another account.
func copyProjectTree(src string, dst string, work *lspCommandWork) error {
  active := map[string]struct{}{}
  return filepath.WalkDir(src, func(current string, entry fs.DirEntry, walkErr error) error {
    if walkErr != nil {
      return unlessUnreadable(walkErr)
    }
    if current == src {
      return nil
    }
    // WalkDir joins the name of every entry to src.
    target := filepath.Join(dst, strings.TrimPrefix(current, src))
    if !isUncopiedDirectory(entry.Name()) {
      return copyProjectEntry(current, target, active, work)
    }
    if parent := filepath.Dir(current); parent != src && entry.Name() == "node_modules" {
      if err := linkPackageModules(parent, filepath.Dir(target)); err != nil {
        return err
      }
    }
    if entry.IsDir() {
      return filepath.SkipDir
    }
    return nil
  })
}

// copyProjectEntry copies one entry. A plain directory is created empty, because
// WalkDir descends into it. WalkDir enters no link, so the content of a linked
// directory is copied here, under the logical name (samchon/ttsc#614).
//
// active holds the directories that the links around this entry name. A link
// back to one of them ends there, while two links to one directory each get its
// content.
func copyProjectEntry(src string, dst string, active map[string]struct{}, work *lspCommandWork) error {
  info, err := os.Stat(src)
  if err != nil {
    // The entry was listed, so it is a link that leads nowhere or gone.
    return nil
  }
  if info.Mode().IsRegular() {
    text, err := os.ReadFile(src)
    if err != nil {
      return unlessUnreadable(err)
    }
    work.copyFile()
    return os.WriteFile(dst, text, info.Mode().Perm()|0o200)
  }
  if !info.IsDir() {
    return nil
  }
  // The copy of a read-only directory still receives its files.
  mode := info.Mode().Perm() | 0o700
  // Go reports a junction as ModeSymlink on current toolchains and as
  // ModeIrregular on older ones.
  if link, err := os.Lstat(src); err != nil || link.Mode()&(os.ModeSymlink|os.ModeIrregular) == 0 {
    return os.MkdirAll(dst, mode)
  }
  physical := resolveDirLink(src)
  if _, around := active[physical]; around {
    return nil
  }
  active[physical] = struct{}{}
  defer delete(active, physical)
  entries, err := os.ReadDir(src)
  if err != nil {
    return unlessUnreadable(err)
  }
  if err := os.MkdirAll(dst, mode); err != nil {
    return err
  }
  for _, entry := range entries {
    if !isUncopiedDirectory(entry.Name()) {
      err = copyProjectEntry(filepath.Join(src, entry.Name()), filepath.Join(dst, entry.Name()), active, work)
    } else if entry.Name() == "node_modules" {
      err = linkPackageModules(src, dst)
    }
    if err != nil {
      return err
    }
  }
  return nil
}

// linkPackageModules links the node_modules of a package below the project into
// its copy, because that dependency scope is not the one of the project.
func linkPackageModules(src string, dst string) error {
  if info, err := os.Stat(filepath.Join(src, "node_modules")); err != nil || !info.IsDir() {
    return nil
  }
  return configloader.LinkModules(dst, src)
}

// unlessUnreadable drops the error of an entry that is gone or forbidden.
func unlessUnreadable(err error) error {
  if errors.Is(err, fs.ErrNotExist) || errors.Is(err, fs.ErrPermission) {
    return nil
  }
  return err
}

func isUncopiedDirectory(name string) bool {
  switch name {
  case ".git", ".hg", ".svn", "node_modules":
    return true
  default:
    return false
  }
}
