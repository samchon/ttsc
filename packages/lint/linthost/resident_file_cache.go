package linthost

import (
  "sync"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// cachedFileLint retains the AST-only portion of one source file's lint pass
// for one immutable (Engine, cwd) generation. Type-aware and contributor file
// rules depend on cross-file types or project-rule state and always re-run on
// each cycle, while pure built-in AST rules and parsed inline directives depend
// solely on the exact *ast.SourceFile reused across UpdateProgram generations.
type cachedFileLint struct {
  directives      *lintInlineDirectives
  astFindings     []*Finding
  hasDynamicRules bool
  ignored         bool
}

// residentFileLintCache caches per-file pure-AST lint results and parsed inline
// directives across resident check-serve cycles. Entries are keyed by exact
// *ast.SourceFile pointer identity (which TypeScript-Go's UpdateProgram reuses
// only for unchanged sources), invalidated whenever the Engine or cwd changes
// or the resident session closes, and pruned to the live Program's files after
// every cycle so retained memory stays bounded by the active Program.
type residentFileLintCache struct {
  mu      sync.RWMutex
  engine  *Engine
  cwd     string
  entries map[*shimast.SourceFile]cachedFileLint
  hits    atomic.Int64
  misses  atomic.Int64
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

// prune drops any cached entry whose *ast.SourceFile is no longer part of the
// active Program so edited or removed files cannot accumulate across cycles.
func (c *residentFileLintCache) prune(live []*shimast.SourceFile) {
  if c == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  if len(c.entries) == 0 {
    return
  }
  keep := make(map[*shimast.SourceFile]struct{}, len(live))
  for _, file := range live {
    if file != nil {
      keep[file] = struct{}{}
    }
  }
  for file := range c.entries {
    if _, ok := keep[file]; !ok {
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
