package evidence

import (
  "encoding/json"
  "strings"
  "sync"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

// fileRuleCacheLimit is the number of weak SourceFile entries from which the
// clean-file memo sweeps out dead ones. Because values store only flags, weak
// node pointers and copied names, and never a strong pointer to any AST node or
// SourceFile, GC reclaims edited or released files immediately, and every live
// entry belongs to a file the host holds.
const fileRuleCacheLimit = 8192

// documentedOptionsCacheLimit caps memoized `evidence/documented` option
// decodings so repeated file checks do not re-run json.Unmarshal per file.
const documentedOptionsCacheLimit = 64

const (
  documentedSymbolType uint8 = 1 << iota
  documentedSymbolFunction
  documentedSymbolProperty
)

// fileRuleCleanState records which pure-AST file rules completed with zero
// findings on one exact `*shimast.SourceFile`.
//
// The verdict on a file with findings is intentionally not cached here:
// re-running the small subset of files with active diagnostics guarantees exact
// `*shimast.Node` reporting without holding any strong reference to the AST or
// SourceFile.
//
// The identities `evidence/documented` and `evidence/review` both judge are
// kept beside the verdicts, so the second rule does not collect them again.
type fileRuleCleanState struct {
  singularClean  bool
  todoClean      bool
  reviewClean    bool
  docChecked     bool
  docMissingMask uint8
  hostsKnown     bool
  hosts          []weakDocumentedHost
}

// weakDocumentedHost is a documentedHost that keeps no part of its file alive.
//
// Its nodes are weak and its targets are copies, because a node reaches its
// SourceFile through its parents and an identifier's text is a slice of the
// whole source.
type weakDocumentedHost struct {
  node    weak.Pointer[shimast.Node]
  nodes   []weak.Pointer[shimast.Node]
  symbol  string
  targets []string
}

func init() {
  shared := newFileRuleCleanCache()
  rule.Register(singularRule{cache: shared})
  rule.Register(documentedRule{cache: shared, options: newDocumentedOptionsCache()})
  rule.Register(todoRule{cache: shared})
  rule.Register(reviewRule{cache: shared})
}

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
  if cache == nil {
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
  if cache == nil {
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
    // The next sweep waits until half of the entries can be dead, so the sweeps
    // cost no more than the files that were added.
    cache.limit = max(fileRuleCacheLimit, 2*len(cache.entries))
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

// documentedHosts answers a file's public identities, collecting them at most
// once for both rules that judge them.
//
// Only a file that may carry an evidence tag is remembered. `evidence/review`
// asks about no other file, so keeping the rest would hold memory nobody reads.
func (cache *fileRuleCleanCache) documentedHosts(file *shimast.SourceFile) []documentedHost {
  if cache == nil {
    return documentedHosts(file)
  }
  if state, ok := cache.lookup(file); ok && state.hostsKnown {
    hosts := make([]documentedHost, 0, len(state.hosts))
    for _, kept := range state.hosts {
      nodes := make([]*shimast.Node, 0, len(kept.nodes))
      for _, node := range kept.nodes {
        nodes = append(nodes, node.Value())
      }
      hosts = append(hosts, documentedHost{
        Node:    kept.node.Value(),
        Nodes:   nodes,
        Symbol:  kept.symbol,
        Targets: kept.targets,
      })
    }
    return hosts
  }
  hosts := documentedHosts(file)
  known := mayContainEvidenceTag(file.Text())
  var kept []weakDocumentedHost
  if known {
    kept = make([]weakDocumentedHost, 0, len(hosts))
    for _, host := range hosts {
      weakened := weakDocumentedHost{
        node:    weak.Make(host.Node),
        nodes:   make([]weak.Pointer[shimast.Node], 0, len(host.Nodes)),
        symbol:  host.Symbol,
        targets: make([]string, 0, len(host.Targets)),
      }
      for _, node := range host.Nodes {
        weakened.nodes = append(weakened.nodes, weak.Make(node))
      }
      for _, target := range host.Targets {
        weakened.targets = append(weakened.targets, strings.Clone(target))
      }
      kept = append(kept, weakened)
    }
  }
  cache.update(file, func(state *fileRuleCleanState) {
    state.hostsKnown = known
    state.hosts = kept
  })
  return hosts
}

func documentedSymbolBit(symbol string) uint8 {
  switch symbol {
  case "type":
    return documentedSymbolType
  case "function":
    return documentedSymbolFunction
  default:
    return documentedSymbolProperty
  }
}

func documentedSelectionMask(selected symbolSet) uint8 {
  var mask uint8
  for symbol := range selected {
    mask |= documentedSymbolBit(symbol)
  }
  return mask
}

// containsFold reports whether text holds the needle in any case, without a
// lowercased copy of the text. The needle opens with a byte that has no case.
func containsFold(text string, needle string) bool {
  for {
    at := strings.IndexByte(text, needle[0])
    if at < 0 || len(text)-at < len(needle) {
      return false
    }
    if strings.EqualFold(text[at:at+len(needle)], needle) {
      return true
    }
    text = text[at+1:]
  }
}

type cachedDocumentedOptions struct {
  selected symbolSet
  problems []string
}

type documentedOptionsCache struct {
  mutex   sync.RWMutex
  entries map[string]cachedDocumentedOptions
}

func newDocumentedOptionsCache() *documentedOptionsCache {
  return &documentedOptionsCache{
    entries: map[string]cachedDocumentedOptions{},
  }
}

func (cache *documentedOptionsCache) decode(raw json.RawMessage) (symbolSet, []string) {
  if cache == nil {
    return decodeDocumentedOptions(raw)
  }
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
  if len(cache.entries) >= documentedOptionsCacheLimit {
    // Files ask for their options in one order, so removing the oldest would
    // leave no later request a hit. A range starts at a random entry.
    for victim := range cache.entries {
      delete(cache.entries, victim)
      break
    }
  }
  cache.entries[key] = cachedDocumentedOptions{
    selected: selected,
    problems: problems,
  }
  return selected, problems
}
