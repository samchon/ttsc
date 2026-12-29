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
// Rules that read state outside the source keep their findings while everything
// they recorded reading stands. Uncacheable contributor rules always re-run.
type cachedFileLint struct {
  resolved          ResolvedRuleConfig
  astCache          *fileASTCache
  directives        *lintInlineDirectives
  astFindings       []*Finding
  typeFindings      []*Finding
  typeFindingsValid bool
  // typePackages holds the packages the type findings rest on. A name in a
  // manifest can change without a type.
  typePackages        []packageAnswer
  hasTypeRules        bool
  hasUncacheableRules bool
  ignored             bool

  hasObservedRules bool
  observedFindings []*Finding
  observedTargets  []*importTarget
  // observedModules holds what the Program resolved the asked specifiers to.
  observedModules []moduleAnswer
  // observedIsolated is what a rule heard about `isolatedDeclarations`. A check
  // that took the findings from disk holds none, because the hash of its settings
  // covers every compiler option.
  observedIsolated *bool
  // observedIndex and observedVersion name the import target index and its
  // version when the findings were made or their targets last confirmed.
  observedIndex     *importTargets
  observedVersion   uint64
  observedUnwatched bool
}

// countImports accounts for a result entering or leaving a file cache.
// Different package caches can share an answer. A borrowed check already
// retains only what the current cycle asked for.
func (entry *cachedFileLint) countImports(delta int) {
  index := entry.observedIndex
  if len(entry.observedTargets) == 0 || index == nil || !index.standalone {
    return
  }
  index.mu.Lock()
  for _, target := range entry.observedTargets {
    target.readers += delta
    if target.readers == 0 {
      index.candidates = append(index.candidates, target)
    }
  }
  index.mu.Unlock()
}

// residentFileLintCache caches per-file pure-AST and type-scoped lint results
// and parsed inline directives across resident check cycles. Entries are keyed
// by exact *ast.SourceFile pointer identity (which TypeScript-Go's
// UpdateProgram reuses only for unchanged sources), invalidated whenever the
// Engine or cwd changes or the resident session closes, dropped when a moved
// physical path can change what the config says about their source, and pruned
// to the live Program's files after every cycle so retained memory stays bounded
// by the active Program.
type residentFileLintCache struct {
  mu      sync.RWMutex
  engine  *Engine
  cwd     string
  entries map[*shimast.SourceFile]cachedFileLint
  // imports is set only when this cache acquired standalone import readers.
  imports *importTargets
  // links are the ones every entry was made under, or still stands under.
  links    *pathLinks
  hits     atomic.Int64
  typeHits atomic.Int64
  // observedRuns counts the files whose observed rules ran.
  observedRuns atomic.Int64
  misses       atomic.Int64
}

func (c *residentFileLintCache) prepare(engine *Engine, cwd string) {
  if c == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  if c.engine != engine || c.cwd != cwd {
    c.releaseImports()
    c.engine = engine
    c.cwd = cwd
    clear(c.entries)
  }
}

// follow drops the entries that engine's config can decide differently under
// links, before a cycle over them starts.
func (c *residentFileLintCache) follow(engine *Engine, links *pathLinks) {
  c.mu.Lock()
  defer c.mu.Unlock()
  if moved := links.movedSince(c.links, engine.config); moved != nil {
    for file := range c.entries {
      if moved(string(file.FileName())) {
        c.remove(file)
      }
    }
  }
  c.links = links
}

// invalidateTypeFindings marks cached type-scoped findings invalid across all
// entries while keeping pure-AST findings and parsed inline directives warm.
// Called when the compiler options changed, which can move every type.
func (c *residentFileLintCache) invalidateTypeFindings() {
  c.invalidateAffectedTypeFindings(allFilesAffected())
}

// invalidateAffectedTypeFindings does the same for the files of affected only.
func (c *residentFileLintCache) invalidateAffectedTypeFindings(affected affectedFileSet) {
  if c == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  if !affected.allAffected {
    for file := range affected.files {
      if entry, ok := c.entries[file]; ok && entry.typeFindingsValid {
        entry.typeFindings = nil
        entry.typePackages = nil
        entry.typeFindingsValid = false
        c.entries[file] = entry
      }
    }
    return
  }
  for file, entry := range c.entries {
    if entry.typeFindingsValid {
      entry.typeFindings = nil
      entry.typePackages = nil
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
  c.releaseImports()
  c.engine = nil
  c.cwd = ""
  c.entries = nil
  c.links = nil
}

func (c *residentFileLintCache) lookup(file *shimast.SourceFile) (cachedFileLint, bool) {
  if c == nil || file == nil {
    return cachedFileLint{}, false
  }
  c.mu.RLock()
  entry, ok := c.entries[file]
  c.mu.RUnlock()
  // Confirm outside the cache lock. A borrowed check may need to list a
  // directory here, and only the observed part can lose its authority.
  if !entry.observedIndex.confirmTargets(entry.observedTargets) {
    entry.observedIndex = nil
  }
  return entry, ok
}

// confirmImports admits a whole sibling only after every retained file
// supplied its current import proof. Called before any file workers start.
func (c *residentFileLintCache) confirmImports(index *importTargets, files []*shimast.SourceFile) bool {
  if index == nil || index.previous == nil {
    return true
  }
  for _, file := range files {
    entry, ok := c.entries[file]
    if !ok || entry.hasObservedRules && (entry.observedIndex != index || !index.confirmTargets(entry.observedTargets)) {
      return false
    }
  }
  return true
}

// confirmModules reports whether the Program still resolves what the observed
// rules of files asked it for to the same files.
func (c *residentFileLintCache) confirmModules(modules programModules, files []*shimast.SourceFile) bool {
  for _, file := range files {
    if !modules.stand(file, c.entries[file].observedModules) {
      return false
    }
  }
  return true
}

// confirmPackages reports whether the Program still finds what the type rules of
// files asked for in the same packages.
func (c *residentFileLintCache) confirmPackages(modules programModules, files []*shimast.SourceFile) bool {
  for _, file := range files {
    if !modules.packagesStand(c.entries[file].typePackages) {
      return false
    }
  }
  return true
}

func (c *residentFileLintCache) store(file *shimast.SourceFile, entry cachedFileLint) {
  if c == nil || file == nil {
    return
  }
  c.mu.Lock()
  if c.entries == nil {
    c.entries = make(map[*shimast.SourceFile]cachedFileLint)
  }
  if c.imports != nil {
    if before, ok := c.entries[file]; ok {
      before.countImports(-1)
    }
  }
  c.keepImports(&entry)
  c.entries[file] = entry
  c.mu.Unlock()
}

// drop forgets one file, so its next cycle runs every rule again.
func (c *residentFileLintCache) drop(file *shimast.SourceFile) {
  if c == nil {
    return
  }
  c.mu.Lock()
  c.remove(file)
  c.mu.Unlock()
}

// remove forgets one entry while the caller holds the cache lock.
func (c *residentFileLintCache) remove(file *shimast.SourceFile) {
  if c.imports != nil {
    entry := c.entries[file]
    entry.countImports(-1)
  }
  delete(c.entries, file)
}

func (c *residentFileLintCache) updateTypeFindings(file *shimast.SourceFile, findings []*Finding, packages []packageAnswer) {
  if c == nil || file == nil {
    return
  }
  c.mu.Lock()
  if entry, ok := c.entries[file]; ok {
    entry.typeFindings = append([]*Finding(nil), findings...)
    entry.typeFindingsValid = true
    entry.typePackages = packages
    c.entries[file] = entry
  }
  c.mu.Unlock()
}

// confirmTargetVersion saves a successful scan of a nonempty standalone
// target list. A change elsewhere would otherwise cost another scan on every
// subsequent hit (#3303). Only the version changes, so readers stay in place.
func (c *residentFileLintCache) confirmTargetVersion(file *shimast.SourceFile, checked *cachedFileLint) {
  c.mu.Lock()
  defer c.mu.Unlock()
  current, ok := c.entries[file]
  // Only stamp the exact immutable list that stood before taking the lock.
  if ok && current.observedIndex == checked.observedIndex &&
    len(current.observedTargets) == len(checked.observedTargets) &&
    &current.observedTargets[0] == &checked.observedTargets[0] {
    current.observedVersion = checked.observedIndex.version
    c.entries[file] = current
  }
}

// updateObserved keeps the observed rules' part of entry for file.
func (c *residentFileLintCache) updateObserved(file *shimast.SourceFile, entry cachedFileLint) {
  if c == nil || file == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  if current, ok := c.entries[file]; ok {
    current.countImports(-1)
    c.keepImports(&entry)
    current.observedFindings = entry.observedFindings
    current.observedTargets = entry.observedTargets
    current.observedModules = entry.observedModules
    current.observedIsolated = entry.observedIsolated
    current.observedIndex, current.observedVersion = entry.observedIndex, entry.observedVersion
    current.observedUnwatched = entry.observedUnwatched
    c.entries[file] = current
  }
}

func (c *residentFileLintCache) keepImports(entry *cachedFileLint) {
  if len(entry.observedTargets) != 0 && entry.observedIndex != nil && entry.observedIndex.standalone {
    c.imports = entry.observedIndex
    entry.countImports(1)
  }
}

// releaseImports runs under the cache lock before retiring an engine.
func (c *residentFileLintCache) releaseImports() {
  if c.imports != nil && c.imports.standalone {
    for _, entry := range c.entries {
      entry.countImports(-1)
    }
  }
  c.imports = nil
}

// prune drops any cached entry whose *ast.SourceFile is no longer part of the
// active Program so edited or removed files cannot accumulate across cycles.
func (c *residentFileLintCache) prune(live map[*shimast.SourceFile]struct{}) {
  if c == nil {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  for file := range c.entries {
    if _, ok := live[file]; !ok {
      c.remove(file)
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
