package linthost

import (
  "crypto/sha256"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// The answers a check-serve host gives about paths outside its Program
// (`candidates`). A host without a loaded Program cannot tell.
const (
  membershipMoved   = "moved"
  membershipSame    = "same"
  membershipUnknown = "unknown"
)

// programLookups records what one Program asked the filesystem while it was
// built, so a path that appears, leaves or changes later can be judged without
// building another Program (#2145).
//
// TypeScript-Go exposes no failed lookups. It loads through the filesystem the
// host supplies, though, so every candidate its resolution tried, every
// directory it listed and every manifest it read passes here. Source text is not
// recorded, because the Program holds it. The config's own file selection runs
// before the recorder starts and is judged by selecting again.
//
// Keys are the compiler's spellings. The record lives as long as its Program.
type programLookups struct {
  vfs.FS
  files       sync.Map // RootedFilePath -> bool
  directories sync.Map // RootedDirectoryPath -> bool
  entries     sync.Map // RootedDirectoryPath -> vfs.Entries
  realpaths   sync.Map // RootedPath -> RootedPath
  documents   sync.Map // RootedFilePath -> [sha256.Size]byte
}

func newProgramLookups(inner vfs.FS) *programLookups {
  return &programLookups{FS: inner}
}

func (fs *programLookups) FileExists(path shimtspath.RootedFilePath) bool {
  exists := fs.FS.FileExists(path)
  fs.files.Store(path, exists)
  return exists
}

// ReadFile records a JSON document's text, since a manifest decides resolution
// by its content, and a failed read as a missing file.
func (fs *programLookups) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  text, ok := fs.FS.ReadFile(path)
  if !ok {
    fs.files.Store(path, false)
  } else if isJSONDocument(string(path)) {
    fs.documents.Store(path, sha256.Sum256([]byte(text)))
  }
  return text, ok
}

func (fs *programLookups) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  exists := fs.FS.DirectoryExists(path)
  fs.directories.Store(path, exists)
  return exists
}

func (fs *programLookups) GetAccessibleEntries(path shimtspath.RootedDirectoryPath) vfs.Entries {
  entries := fs.FS.GetAccessibleEntries(path)
  fs.entries.Store(path, vfs.Entries{
    Directories: slices.Clone(entries.Directories),
    Files:       slices.Clone(entries.Files),
    Symlinks:    maps.Clone(entries.Symlinks),
  })
  return entries
}

// Stat answers existence and kind together, which the two predicates record.
func (fs *programLookups) Stat(path shimtspath.RootedPath) vfs.FileInfo {
  info := fs.FS.Stat(path)
  fs.files.Store(shimtspath.RootedFilePath(string(path)), info != nil && !info.IsDir())
  fs.directories.Store(shimtspath.RootedDirectoryPath(string(path)), info != nil && info.IsDir())
  return info
}

func (fs *programLookups) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  realpath := fs.FS.Realpath(path)
  fs.realpaths.Store(path, realpath)
  return realpath
}

// merge takes the later answers of an update that kept the Program's graph.
func (fs *programLookups) merge(later *programLookups) {
  for _, pair := range [][2]*sync.Map{
    {&fs.files, &later.files},
    {&fs.directories, &later.directories},
    {&fs.entries, &later.entries},
    {&fs.realpaths, &later.realpaths},
    {&fs.documents, &later.documents},
  } {
    pair[1].Range(func(key, value any) bool {
      pair[0].Store(key, value)
      return true
    })
  }
}

// moved reports whether current answers differently for any recorded lookup of
// a path that relates to one `concerns` accepts.
func (fs *programLookups) moved(current vfs.FS, concerns func(path string) bool) bool {
  return lookupMoved(&fs.files, concerns, func(path shimtspath.RootedFilePath, before bool) bool {
    return current.FileExists(path) != before
  }) || lookupMoved(&fs.directories, concerns, func(path shimtspath.RootedDirectoryPath, before bool) bool {
    return current.DirectoryExists(path) != before
  }) || lookupMoved(&fs.documents, concerns, func(path shimtspath.RootedFilePath, before [sha256.Size]byte) bool {
    text, ok := current.ReadFile(path)
    return !ok || sha256.Sum256([]byte(text)) != before
  }) || lookupMoved(&fs.entries, concerns, func(path shimtspath.RootedDirectoryPath, before vfs.Entries) bool {
    now := current.GetAccessibleEntries(path)
    // A missing link set makes the compiler resolve child paths that a
    // known empty set lets it derive from the parent (#3160).
    return !slices.Equal(before.Files, now.Files) || !slices.Equal(before.Directories, now.Directories) ||
      (before.Symlinks == nil) != (now.Symlinks == nil) || !maps.Equal(before.Symlinks, now.Symlinks)
  }) || lookupMoved(&fs.realpaths, concerns, func(path, before shimtspath.RootedPath) bool {
    return current.Realpath(path) != before
  })
}

// Filter the names before consulting the disk. The comparison belongs to
// the whole map, so unrelated entries need no callback of their own.
func lookupMoved[Path ~string, Answer any](answers *sync.Map, concerns func(string) bool, differs func(Path, Answer) bool) bool {
  moved := false
  answers.Range(func(key, value any) bool {
    path := key.(Path)
    moved = concerns(string(path)) && differs(path, value.(Answer))
    return !moved
  })
  return moved
}

func isJSONDocument(path string) bool {
  const suffix = ".json"
  return len(path) >= len(suffix) && strings.EqualFold(path[len(path)-len(suffix):], suffix)
}

// membershipAnswer decides whether loading the Program again could hold other
// files because of candidates: absolute paths that appeared, left or changed.
//
// Four things select a Program's files, and each is compared with the disk as it
// is now: the config's file selection, every lookup resolution made at, above or
// below a candidate, the manifests it read, and the text of its own sources. A
// lookup can also have missed a source under the name of a package link that
// leads to it. Nothing else is read, so a path the compiler never asked for
// answers `same` without a load.
func (s *residentCheckState) membershipAnswer(candidates []string) string {
  p := s.program
  if p == nil || p.tsProgram == nil || p.parsed == nil || p.lookups == nil {
    return membershipUnknown
  }
  current := p.compilerHostFS()
  sensitivity := vfs.CaseSensitivityOf(current)
  canonical := func(path string) string {
    return shimtspath.Canonicalize(sensitivity, shimtspath.NormalizePath(path))
  }
  asked := make(map[string]string, len(candidates))
  above := make(map[string]struct{})
  var members []shimtspath.PathKey
  unknown := false
  reselect := false
  for _, candidate := range candidates {
    if !filepath.IsAbs(candidate) {
      unknown = true
      break
    }
    key := canonical(candidate)
    if asked[key] == candidate {
      continue
    }
    file, redirected := p.indexedSource(candidate)
    if redirected {
      // The other installation's text says nothing about this candidate.
      unknown = true
      break
    }
    if file != nil {
      text, ok := p.readSource(file.FileName())
      if !ok || text != shimast.SourceFileInputText(file) {
        return membershipMoved
      }
      members = append(members, file.PathKey())
    }
    asked[key] = candidate
    for parent := parentPath(key); parent != ""; parent = parentPath(parent) {
      if _, seen := above[parent]; seen {
        break
      }
      above[parent] = struct{}{}
    }
    reselect = reselect || p.mayBeSelected(candidate)
  }
  // One recovered package link can lead to any of the members seen before
  // the first inconclusive name. Batch those members for each resolver.
  if p.configMissed.Has(p.sourceDisk(), members...) || p.missed.Has(p.sourceDisk(), members...) {
    return membershipMoved
  }
  if unknown {
    return membershipUnknown
  }
  // A candidate can be a directory or a link, so what resolution asked below it
  // counts as much as what it asked above it.
  if p.lookups.moved(current, func(path string) bool {
    key := canonical(path)
    if _, ok := above[key]; ok {
      return true
    }
    for ; key != ""; key = parentPath(key) {
      if _, ok := asked[key]; ok {
        return true
      }
    }
    return false
  }) {
    return membershipMoved
  }
  if reselect && !slices.Equal(
    p.parsed.FileNames(),
    p.parsed.ReloadFileNamesOfParsedCommandLine(current).FileNames(),
  ) {
    return membershipMoved
  }
  return membershipSame
}

// mayBeSelected is the cheap test before the config's patterns walk the disk
// again. Anything but a plain or missing file can hold selected files that its
// own name does not match.
func (p *program) mayBeSelected(candidate string) bool {
  if info, err := os.Lstat(candidate); err == nil && !info.Mode().IsRegular() {
    return true
  }
  name, ok := shimtspath.TryRootedFilePathFromAbsolute(candidate)
  return !ok || p.parsed.PossiblyMatchesFileName(name)
}

// parentPath is the directory of a normalized path, or "" above its root.
func parentPath(path string) string {
  path = strings.TrimSuffix(path, "/")
  end := strings.LastIndexByte(path, '/')
  if end <= 0 {
    return ""
  }
  return path[:end]
}
