package linthost

import (
  "maps"
  "path/filepath"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
)

// pathLinks holds the physical paths of one moment that differ from their
// names. A name it does not hold is its own physical path, and nil holds none.
//
// A config pattern matches the physical path of a source relative to that of
// the config's directory. A cache of such answers therefore keeps the pathLinks
// they were given under, and an answer stands while neither path moved.
// pathLinks never changes, so all caches of one check share it, and a project
// without links stores nothing.
type pathLinks struct {
  // Directories holds those of source directories and of the directories that
  // config patterns are relative to.
  Directories map[string]string `json:"directories,omitempty"`
  // Files holds those of sources that their directory does not give.
  Files map[string]string `json:"files,omitempty"`
}

func (l *pathLinks) directory(path string) string {
  if l != nil {
    if physical, ok := l.Directories[path]; ok {
      return physical
    }
  }
  return path
}

func (l *pathLinks) file(absolute string) string {
  if l == nil {
    return absolute
  }
  if physical, ok := l.Files[absolute]; ok {
    return physical
  }
  if physical, ok := l.Directories[filepath.Dir(absolute)]; ok {
    return filepath.Join(physical, filepath.Base(absolute))
  }
  return absolute
}

func (l *pathLinks) equal(other *pathLinks) bool {
  return l == other || l != nil && other != nil &&
    maps.Equal(l.Directories, other.Directories) && maps.Equal(l.Files, other.Files)
}

// movedSince returns nil if every path is where it was under before, or if
// resolver matches no pattern against a physical path. Otherwise it returns a
// test for the sources about which resolver can answer differently now. Where a
// directory moved that patterns are relative to, those are all.
func (l *pathLinks) movedSince(before *pathLinks, resolver RuleResolver) func(fileName string) bool {
  if l.equal(before) {
    return nil
  }
  bases, known := matchBases(resolver)
  if known && len(bases) == 0 {
    return nil
  }
  for _, base := range bases {
    if l.directory(base) != before.directory(base) {
      return func(string) bool { return true }
    }
  }
  return func(fileName string) bool {
    absolute := absoluteProjectPath("", fileName)
    return l.file(absolute) != before.file(absolute)
  }
}

// matchBases returns the directories that the patterns of resolver are relative
// to, once each. A pattern without such a directory matches the name alone.
// known is false for a resolver of another kind, whose patterns nobody can tell.
func matchBases(resolver RuleResolver) (bases []string, known bool) {
  for {
    switch wrapped := resolver.(type) {
    case boundProjectRuleResolver:
      resolver = wrapped.RuleResolver
    case formatCommandResolver:
      resolver = wrapped.inner
    case RuleConfig, InlineRuleResolver:
      return nil, true
    case *ConfigStore:
      if wrapped == nil {
        return nil, true
      }
      for _, entry := range wrapped.entries {
        if entry.BaseDir == "" || len(entry.Files) == 0 && len(entry.Ignores) == 0 {
          continue
        }
        if base := absoluteMatchBase(entry.BaseDir); !slices.Contains(bases, base) {
          bases = append(bases, base)
        }
      }
      return bases, true
    default:
      return nil, false
    }
  }
}

func absoluteMatchBase(baseDir string) string {
  if absolute, err := filepath.Abs(baseDir); err == nil {
    return absolute
  }
  return baseDir
}

// linksFor returns the links that decide what engine's config says about files.
// The index already answers every lintable file of a prepared generation.
// Without that preparation, only files are resolved.
func (p *program) linksFor(engine *Engine, files []*shimast.SourceFile) *pathLinks {
  if p.tsProgram == nil {
    return nil
  }
  index := p.physicalIndex()
  if !index.ready() {
    for _, file := range files {
      if file == nil {
        continue
      }
      if name := string(file.FileName()); !bundled.IsBundled(name) {
        index.resolve(absoluteProjectPath(p.cwd, name))
      }
    }
  }
  bases, _ := matchBases(engine.config)
  for _, base := range bases {
    index.base(base)
  }
  return index.current()
}
