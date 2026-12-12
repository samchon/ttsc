package linthost

import (
  "sync"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// fileASTCache holds pure-AST derived data (such as extracted boundary
// dependencies) tied to one immutable *ast.SourceFile pointer. Owned by
// cachedFileLint so it shares the exact per-cycle pruning lifetime of active
// SourceFiles and never retains retired AST nodes.
type fileASTCache struct {
  mu     sync.RWMutex
  values map[any]any
}

func (c *fileASTCache) load(key any) (any, bool) {
  if c == nil {
    return nil, false
  }
  c.mu.RLock()
  value, ok := c.values[key]
  c.mu.RUnlock()
  return value, ok
}

func (c *fileASTCache) store(key, value any) {
  if c == nil {
    return
  }
  c.mu.Lock()
  if c.values == nil {
    c.values = make(map[any]any, 2)
  }
  c.values[key] = value
  c.mu.Unlock()
}

// cachedFileLint retains the pure-AST and type-scoped portions of one source
// file's lint pass for one immutable (Engine, cwd) generation. Pure AST rules
// and parsed inline directives depend solely on the exact *ast.SourceFile
// pointer reused across UpdateProgram generations; type-scoped rules depend
// additionally on the file's transitive TypeScript dependency closure and are
// reused whenever the file is outside the current generation's affected set.
// External-state and uncacheable contributor rules always re-run.
type cachedFileLint struct {
  resolved            ResolvedRuleConfig
  astCache            *fileASTCache
  directives          *lintInlineDirectives
  astFindings         []*Finding
  typeFindings        []*Finding
  typeFindingsValid   bool
  hasTypeRules        bool
  hasUncacheableRules bool
  ignored             bool
}

// residentFileLintCache caches per-file pure-AST and type-scoped lint results
// and parsed inline directives across resident check cycles. Entries are keyed
// by exact *ast.SourceFile pointer identity (which TypeScript-Go's
// UpdateProgram reuses only for unchanged sources), invalidated whenever the
// Engine or cwd changes or the resident session closes, and pruned to the live
// Program's files after every cycle so retained memory stays bounded by the
// active Program.
type residentFileLintCache struct {
  mu       sync.RWMutex
  engine   *Engine
  cwd      string
  entries  map[*shimast.SourceFile]cachedFileLint
  hits     atomic.Int64
  typeHits atomic.Int64
  misses   atomic.Int64
}

func (c *residentFileLintCache) prepare(engine *Engine, cwd string) {
  if c == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  if c.engine != engine || c.cwd != cwd {
    c.engine = engine
    c.cwd = cwd
    clear(c.entries)
  }
}

// invalidateTypeFindings marks cached type-scoped findings invalid across all
// entries while keeping pure-AST findings and parsed inline directives warm.
// Called on a full Program reload where compiler options or ambient topology
// may have changed even when ParsedFileCache reused unchanged *ast.SourceFiles.
func (c *residentFileLintCache) invalidateTypeFindings() {
  if c == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  for file, entry := range c.entries {
    if entry.typeFindingsValid {
      entry.typeFindings = nil
      entry.typeFindingsValid = false
      c.entries[file] = entry
    }
  }
}

func (c *residentFileLintCache) clear() {
  if c == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  c.engine = nil
  c.cwd = ""
  c.entries = nil
}

func (c *residentFileLintCache) lookup(file *shimast.SourceFile) (cachedFileLint, bool) {
  if c == nil || file == nil {
    return cachedFileLint{}, false
  }
  c.mu.RLock()
  entry, ok := c.entries[file]
  c.mu.RUnlock()
  return entry, ok
}

func (c *residentFileLintCache) store(file *shimast.SourceFile, entry cachedFileLint) {
  if c == nil || file == nil {
    return
  }
  c.mu.Lock()
  if c.entries == nil {
    c.entries = make(map[*shimast.SourceFile]cachedFileLint)
  }
  c.entries[file] = entry
  c.mu.Unlock()
}

func (c *residentFileLintCache) updateTypeFindings(file *shimast.SourceFile, findings []*Finding) {
  if c == nil || file == nil {
    return
  }
  c.mu.Lock()
  if entry, ok := c.entries[file]; ok {
    entry.typeFindings = append([]*Finding(nil), findings...)
    entry.typeFindingsValid = true
    c.entries[file] = entry
  }
  c.mu.Unlock()
}

// liveSourceFiles belongs to one synchronous cleanup. The consumer and all
// reached siblings share the Program's source identities (#2118).
type liveSourceFiles struct {
  files []*shimast.SourceFile
  index map[*shimast.SourceFile]struct{}
}

// contains builds the index on the first cache entry. An edit replaces a
// source at the same path, so only the exact pointer can keep a cached result.
func (live *liveSourceFiles) contains(file *shimast.SourceFile) bool {
  if live == nil || file == nil {
    return false
  }
  if live.index == nil {
    live.index = make(map[*shimast.SourceFile]struct{}, len(live.files))
    for _, current := range live.files {
      live.index[current] = struct{}{}
    }
  }
  _, ok := live.index[file]
  return ok
}

// prune drops any cached entry whose *ast.SourceFile is no longer part of the
// active Program so edited or removed files cannot accumulate across cycles.
func (c *residentFileLintCache) prune(live *liveSourceFiles) {
  if c == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  for file := range c.entries {
    if !live.contains(file) {
      delete(c.entries, file)
    }
  }
}

func (c *residentFileLintCache) size() int {
  if c == nil {
    return 0
  }
  c.mu.RLock()
  n := len(c.entries)
  c.mu.RUnlock()
  return n
}
