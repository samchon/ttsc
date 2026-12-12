package evidence

import (
  "encoding/json"
  "strings"
  "sync"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// fileRuleCacheLimit caps the number of weak SourceFile entries retained in the
// clean-file memo. Because values store only scalar flags and never retain
// pointers to any AST node or SourceFile, GC reclaims edited or released files
// immediately; the cap only bounds dead weak-pointer slots between sweeps.
const fileRuleCacheLimit = 8192

// documentedOptionsCacheLimit caps memoized `evidence/documented` option
// decodings so repeated file checks do not re-run json.Unmarshal per file.
const documentedOptionsCacheLimit = 64

const (
  documentedSymbolType uint8 = 1 << iota
  documentedSymbolFunction
  documentedSymbolProperty
  documentedSymbolOther
)

// fileRuleCleanState records which pure-AST file rules completed with zero
// findings on one exact `*shimast.SourceFile`.
//
// Files with findings are intentionally not cached here: re-running the small
// subset of files with active diagnostics guarantees exact `*shimast.Node`
// reporting without holding any strong reference to the AST or SourceFile.
type fileRuleCleanState struct {
  singularClean  bool
  todoClean      bool
  reviewClean    bool
  docChecked     bool
  docMissingMask uint8
}

var fileRuleCache = newFileRuleCleanCache()

type fileRuleCleanCache struct {
  mutex   sync.RWMutex
  limit   int
  entries map[weak.Pointer[shimast.SourceFile]]fileRuleCleanState
}

func newFileRuleCleanCache() *fileRuleCleanCache {
  return &fileRuleCleanCache{
    limit:   fileRuleCacheLimit,
    entries: map[weak.Pointer[shimast.SourceFile]]fileRuleCleanState{},
  }
}

func (cache *fileRuleCleanCache) lookup(file *shimast.SourceFile) (fileRuleCleanState, bool) {
  if cache == nil || file == nil {
    return fileRuleCleanState{}, false
  }
  key := weak.Make(file)
  cache.mutex.RLock()
  state, ok := cache.entries[key]
  cache.mutex.RUnlock()
  return state, ok
}

func (cache *fileRuleCleanCache) update(
  file *shimast.SourceFile,
  mutate func(*fileRuleCleanState),
) {
  if cache == nil || file == nil {
    return
  }
  key := weak.Make(file)
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  if state, exists := cache.entries[key]; exists {
    mutate(&state)
    cache.entries[key] = state
    return
  }
  if len(cache.entries) >= cache.limit {
    for candidate := range cache.entries {
      if candidate.Value() == nil {
        delete(cache.entries, candidate)
      }
    }
    if len(cache.entries) >= cache.limit {
      clear(cache.entries)
    }
  }
  var state fileRuleCleanState
  mutate(&state)
  cache.entries[key] = state
}

func (cache *fileRuleCleanCache) isSingularClean(file *shimast.SourceFile) bool {
  state, ok := cache.lookup(file)
  return ok && state.singularClean
}

func (cache *fileRuleCleanCache) markSingularClean(file *shimast.SourceFile) {
  cache.update(file, func(state *fileRuleCleanState) { state.singularClean = true })
}

func (cache *fileRuleCleanCache) isTodoClean(file *shimast.SourceFile) bool {
  state, ok := cache.lookup(file)
  return ok && state.todoClean
}

func (cache *fileRuleCleanCache) markTodoClean(file *shimast.SourceFile) {
  cache.update(file, func(state *fileRuleCleanState) { state.todoClean = true })
}

func (cache *fileRuleCleanCache) isReviewClean(file *shimast.SourceFile) bool {
  state, ok := cache.lookup(file)
  return ok && state.reviewClean
}

func (cache *fileRuleCleanCache) markReviewClean(file *shimast.SourceFile) {
  cache.update(file, func(state *fileRuleCleanState) { state.reviewClean = true })
}

func (cache *fileRuleCleanCache) documentedMissingMask(file *shimast.SourceFile) (uint8, bool) {
  state, ok := cache.lookup(file)
  return state.docMissingMask, ok && state.docChecked
}

func (cache *fileRuleCleanCache) recordDocumentedMissingMask(file *shimast.SourceFile, mask uint8) {
  cache.update(file, func(state *fileRuleCleanState) {
    state.docChecked = true
    state.docMissingMask = mask
  })
}

func documentedSymbolBit(symbol string) uint8 {
  switch symbol {
  case "type":
    return documentedSymbolType
  case "function":
    return documentedSymbolFunction
  case "property":
    return documentedSymbolProperty
  default:
    return documentedSymbolOther
  }
}

func documentedSelectionMask(selected symbolSet) uint8 {
  var mask uint8
  for symbol := range selected {
    mask |= documentedSymbolBit(symbol)
  }
  return mask
}

// containsFoldASCII reports whether text contains an ASCII needle
// case-insensitively without allocating a lowercased copy of text.
func containsFoldASCII(text string, needle string) bool {
  n := len(needle)
  if n == 0 {
    return true
  }
  if len(text) < n {
    return false
  }
  firstLower := needle[0]
  firstUpper := firstLower
  if firstLower >= 'a' && firstLower <= 'z' {
    firstUpper = firstLower - ('a' - 'A')
  } else if firstLower >= 'A' && firstLower <= 'Z' {
    firstLower = firstLower + ('a' - 'A')
  }
  limit := len(text) - n
  for i := 0; i <= limit; i++ {
    c := text[i]
    if c != firstLower && c != firstUpper {
      continue
    }
    if strings.EqualFold(text[i:i+n], needle) {
      return true
    }
  }
  return false
}

type cachedDocumentedOptions struct {
  selected symbolSet
  problems []string
}

var documentedOptionsMemo = newDocumentedOptionsCache()

type documentedOptionsCache struct {
  mutex   sync.RWMutex
  entries map[string]cachedDocumentedOptions
  order   []string
}

func newDocumentedOptionsCache() *documentedOptionsCache {
  return &documentedOptionsCache{
    entries: map[string]cachedDocumentedOptions{},
  }
}

func (cache *documentedOptionsCache) decode(raw json.RawMessage) (symbolSet, []string) {
  key := string(raw)
  cache.mutex.RLock()
  if cached, hit := cache.entries[key]; hit {
    cache.mutex.RUnlock()
    return cached.selected, cached.problems
  }
  cache.mutex.RUnlock()

  selected, problems := decodeDocumentedOptions(raw)

  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  if cached, hit := cache.entries[key]; hit {
    return cached.selected, cached.problems
  }
  if len(cache.order) >= documentedOptionsCacheLimit {
    delete(cache.entries, cache.order[0])
    cache.order = cache.order[1:]
  }
  cache.entries[key] = cachedDocumentedOptions{
    selected: selected,
    problems: problems,
  }
  cache.order = append(cache.order, key)
  return selected, problems
}
