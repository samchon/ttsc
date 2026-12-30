package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "unicode"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

type configBaseRealPathKey struct {
  baseDir string
}

// configMatchContext deduplicates native ancestor realpath resolution for the
// target file and entry base directories within one ResolveRules call (and
// optionally across files in one read-only Engine lint cycle via memo).
type configMatchContext struct {
  fileName     string
  fileResolved bool
  fileReal     string
  lastBaseDir  string
  lastBaseReal string
  baseReal     map[string]string
  memo         *cycleMemo
}

func (c *configMatchContext) resolveFile(fileName string) string {
  current := c != nil && c.fileName == fileName
  if current && c.fileResolved {
    return c.fileReal
  }
  file := fileName
  if abs, err := filepath.Abs(file); err == nil {
    file = abs
  }
  var resolved string
  if current && c.memo != nil && c.memo.freshPhysicalPaths != nil {
    resolved, _ = c.memo.freshPhysicalPaths.known(file)
  }
  if resolved == "" {
    resolved = pathidentity.Location(file)
  }
  if current {
    c.fileReal = resolved
    c.fileResolved = true
  }
  return resolved
}

func (c *configMatchContext) resolveBase(baseDir string) string {
  if c != nil {
    if c.lastBaseDir == baseDir && c.lastBaseReal != "" {
      return c.lastBaseReal
    }
    if c.baseReal != nil {
      if resolved, ok := c.baseReal[baseDir]; ok {
        c.lastBaseDir = baseDir
        c.lastBaseReal = resolved
        return resolved
      }
    }
    if c.memo != nil {
      if cached, ok := c.memo.values.Load(configBaseRealPathKey{baseDir: baseDir}); ok {
        resolved := cached.(string)
        c.lastBaseDir = baseDir
        c.lastBaseReal = resolved
        return resolved
      }
    }
  }
  base := absoluteMatchBase(baseDir)
  resolved := ""
  if c != nil && c.memo != nil && c.memo.freshPhysicalPaths != nil {
    resolved = c.memo.freshPhysicalPaths.bases[base]
  }
  if resolved == "" {
    resolved = pathidentity.Location(base)
  }
  if c != nil {
    c.lastBaseDir = baseDir
    c.lastBaseReal = resolved
    if c.memo != nil {
      c.memo.values.Store(configBaseRealPathKey{baseDir: baseDir}, resolved)
    } else {
      if c.baseReal == nil {
        c.baseReal = make(map[string]string, 2)
      }
      c.baseReal[baseDir] = resolved
    }
  }
  return resolved
}

// matchAnyPattern reports whether `fileName` matches at least one of the
// provided glob patterns. If baseDir is non-empty, both paths are made
// absolute before computing a relative path so that glob patterns rooted at
// the config file's directory match correctly regardless of the process cwd.
// Files outside the base directory, or on another volume, never match.
func matchAnyPattern(baseDir string, patterns []string, fileName string) bool {
  return matchAnyPatternWith(baseDir, patterns, fileName, nil)
}

func matchAnyPatternWith(baseDir string, patterns []string, fileName string, matchCtx *configMatchContext) bool {
  rel := filepath.ToSlash(fileName)
  base := ""
  if baseDir != "" {
    base = matchCtx.resolveBase(baseDir)
    file := matchCtx.resolveFile(fileName)
    candidate, inside := pathidentity.SystemRelative(base, file)
    if !inside {
      return false
    }
    rel = filepath.ToSlash(candidate)
  }
  rel = strings.TrimPrefix(rel, "./")
  if matchAnyGlob(patterns, rel) {
    return true
  }
  if base == "" {
    return false
  }
  // Most glob misses cannot become matches by changing only case. Rule
  // overrides test every file, so avoid a directory walk for those misses.
  if !mayMatchStoredCase(patterns, rel) {
    return false
  }
  stored := storedRelativeSpelling(base, rel)
  return stored != rel && matchAnyGlob(patterns, stored)
}

func matchAnyGlob(patterns []string, rel string) bool {
  for _, pattern := range patterns {
    if matchGlob(normalizeGlobPattern(pattern), rel) {
      return true
    }
  }
  return false
}

// mayMatchStoredCase is only a negative filter. A glob that cannot match rel
// even without case has no stored-case match to discover.
func mayMatchStoredCase(patterns []string, rel string) bool {
  folded := equalFoldKey(rel)
  for _, pattern := range patterns {
    widened, ok := widenClasses(normalizeGlobPattern(pattern))
    if !ok || matchGlob(equalFoldKey(widened), folded) {
      return true
    }
  }
  return false
}

// widenClasses replaces each character class by the `?` that admits everything
// the class admits, because folding a range would change what it admits. It
// refuses an escape and a class that braces, a further bracket or a slash cut.
func widenClasses(pattern string) (string, bool) {
  if strings.Contains(pattern, `\`) {
    return "", false
  }
  var widened strings.Builder
  for {
    before, class, found := strings.Cut(pattern, "[")
    widened.WriteString(before)
    if !found {
      return widened.String(), true
    }
    members, after, closed := strings.Cut(class, "]")
    if !closed || members == "" || strings.ContainsAny(members, "{,}[/") {
      return "", false
    }
    widened.WriteByte('?')
    pattern = after
  }
}

// equalFoldKey gives two strings one spelling exactly when strings.EqualFold
// holds for them, which is how storedEntryName compares two names.
func equalFoldKey(value string) string {
  if isASCII(value) {
    return strings.ToUpper(value)
  }
  return strings.Map(func(r rune) rune {
    first := r
    for next := unicode.SimpleFold(r); next != r; next = unicode.SimpleFold(next) {
      first = min(first, next)
    }
    return first
  }, value)
}

func isASCII(value string) bool {
  for index := 0; index < len(value); index++ {
    if value[index] >= 0x80 {
      return false
    }
  }
  return true
}

// storedRelativeSpelling returns `rel`, a slash-separated path below `base`,
// spelled the way each directory stores its names. A Program can name a file
// the way an import spelled it, and on a volume that ignores case (macOS's
// default) `SRC/DIRECTORY/index.ts` reaches `src/directory/index.ts` while
// `filepath.EvalSymlinks` keeps the import's spelling, so a glob written
// against the tree missed it (samchon/ttsc#1589). Each component its parent
// does not list exactly is replaced by the one entry equal to it ignoring
// case; a path that does not exist, or a component with no single such entry,
// keeps the given spelling.
func storedRelativeSpelling(base, rel string) string {
  if _, err := os.Stat(filepath.Join(base, filepath.FromSlash(rel))); err != nil {
    return rel
  }
  current := base
  components := strings.Split(rel, "/")
  for index, component := range components {
    if component == "" || component == "." {
      continue
    }
    components[index] = storedEntryName(current, component)
    current = filepath.Join(current, components[index])
  }
  return strings.Join(components, "/")
}

// storedEntryName is the name `directory` stores for `name`: `name` itself when
// the directory lists it, else its single entry equal to it ignoring case.
func storedEntryName(directory, name string) string {
  entries, err := os.ReadDir(directory)
  if err != nil {
    return name
  }
  match := ""
  for _, entry := range entries {
    if entry.Name() == name {
      return name
    }
    if strings.EqualFold(entry.Name(), name) {
      if match != "" {
        return name
      }
      match = entry.Name()
    }
  }
  if match == "" {
    return name
  }
  return match
}

// normalizeGlobPattern normalizes a user-supplied glob pattern to forward
// slashes and strips a leading "./". Patterns that contain no slash are treated
// as basename-only globs by prepending "**/" so that `*.ts` matches any
// TypeScript file regardless of directory depth, matching ESLint's behavior.
func normalizeGlobPattern(pattern string) string {
  pattern = filepath.ToSlash(pattern)
  pattern = strings.TrimPrefix(pattern, "./")
  if !strings.Contains(pattern, "/") {
    return "**/" + pattern
  }
  return pattern
}
