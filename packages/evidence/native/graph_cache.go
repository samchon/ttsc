package evidence

import (
  "container/list"
  "crypto/sha256"
  "encoding/binary"
  "encoding/json"
  "hash"
  "sort"
  "sync"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// graphEvalCacheLimit caps how many distinct projects retain their latest
// graph-evaluation diagnostics in a resident process.
const graphEvalCacheLimit = 64

// graphEvaluations remembers the latest `materializeClaimStates` +
// `evaluateEvidenceGraph` diagnostics per project root, keyed by a structural
// SHA-256 digest of configuration, pre-evaluation diagnostics, and every
// materialized inventory's immutable semantic hash.
//
// In a single-Program workspace checking several projects after a single-file
// edit, untouched sibling projects — and even the edited project when the edit
// touched only non-contract implementation text — produce identical inventory
// semantic hashes and short-circuit full claim materialization and evaluation.
// Only pure diagnostics (strings and severities) are stored; no AST, Program,
// or inventory pointer is retained by this cache.
var graphEvaluations = newGraphEvalCache()

type graphEvalCacheEntry struct {
  project     string
  digest      [32]byte
  diagnostics graphDiagnostics
}

type graphEvalCache struct {
  mutex   sync.Mutex
  limit   int
  entries map[string]*list.Element
  order   *list.List
}

func newGraphEvalCache() *graphEvalCache {
  return newGraphEvalCacheWithLimit(graphEvalCacheLimit)
}

func newGraphEvalCacheWithLimit(limit int) *graphEvalCache {
  if limit <= 0 {
    limit = graphEvalCacheLimit
  }
  return &graphEvalCache{
    limit:   limit,
    entries: map[string]*list.Element{},
    order:   list.New(),
  }
}

func (cache *graphEvalCache) lookup(project string, digest [32]byte) (graphDiagnostics, bool) {
  if cache == nil {
    return nil, false
  }
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  element, exists := cache.entries[project]
  if !exists {
    return nil, false
  }
  entry := element.Value.(*graphEvalCacheEntry)
  if entry.digest != digest {
    return nil, false
  }
  cache.order.MoveToBack(element)
  return append(graphDiagnostics(nil), entry.diagnostics...), true
}

func (cache *graphEvalCache) store(project string, digest [32]byte, diagnostics graphDiagnostics) {
  if cache == nil {
    return
  }
  copied := append(graphDiagnostics(nil), diagnostics...)
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  if element, exists := cache.entries[project]; exists {
    entry := element.Value.(*graphEvalCacheEntry)
    entry.digest = digest
    entry.diagnostics = copied
    cache.order.MoveToBack(element)
    return
  }
  if cache.order.Len() >= cache.limit {
    if oldest := cache.order.Front(); oldest != nil {
      cache.order.Remove(oldest)
      delete(cache.entries, oldest.Value.(*graphEvalCacheEntry).project)
    }
  }
  element := cache.order.PushBack(&graphEvalCacheEntry{
    project:     project,
    digest:      digest,
    diagnostics: copied,
  })
  cache.entries[project] = element
}

// canCacheGraphEvaluation reports whether evaluation depends exclusively on the
// already materialized inventory maps, without consulting `typeScriptLoader`
// for disk-loaded packages, rooted TypeScript references, or link targets.
func canCacheGraphEvaluation(
  config graphConfig,
  typescript map[string]*artifactInventory,
  markdown map[string]*artifactInventory,
  prisma map[string]*artifactInventory,
) bool {
  for _, claim := range config.Claims {
    for _, reference := range claim.References {
      if reference.Type == artifactTypeScript {
        return false
      }
    }
  }
  for _, inventories := range []map[string]*artifactInventory{typescript, markdown, prisma} {
    for _, inventory := range inventories {
      if inventory == nil {
        continue
      }
      for _, declaration := range inventory.Declarations {
        if declaration == nil {
          continue
        }
        if isFileLinkTarget(declaration.Target) || isInlineLinkTarget(declaration.Target) {
          return false
        }
      }
    }
  }
  return true
}

func graphEvaluationDigest(
  root string,
  severity rule.Severity,
  rawOptions json.RawMessage,
  preDiagnostics graphDiagnostics,
  typescript map[string]*artifactInventory,
  markdown map[string]*artifactInventory,
  prisma map[string]*artifactInventory,
  swagger map[string]*artifactInventory,
) [32]byte {
  hasher := sha256.New()
  writeHashString(hasher, root)
  writeHashInt(hasher, int(severity))
  writeHashBytes(hasher, rawOptions)
  writeHashInt(hasher, len(preDiagnostics))
  for _, diagnostic := range preDiagnostics {
    writeHashInt(hasher, int(diagnostic.Severity))
    writeHashString(hasher, diagnostic.Message)
  }
  writeInventoryMapHash(hasher, typescript)
  writeInventoryMapHash(hasher, markdown)
  writeInventoryMapHash(hasher, prisma)
  writeInventoryMapHash(hasher, swagger)
  var sum [32]byte
  copy(sum[:], hasher.Sum(nil))
  return sum
}

func writeInventoryMapHash(hasher hash.Hash, inventories map[string]*artifactInventory) {
  keys := make([]string, 0, len(inventories))
  for key := range inventories {
    keys = append(keys, key)
  }
  sort.Strings(keys)
  writeHashInt(hasher, len(keys))
  for _, key := range keys {
    writeHashString(hasher, key)
    sum := inventorySemanticHash(inventories[key])
    hasher.Write(sum[:])
  }
}

func inventorySemanticHash(inventory *artifactInventory) [32]byte {
  if inventory == nil {
    return [32]byte{}
  }
  if inventory.HasSemanticHash {
    return inventory.SemanticHash
  }
  return computeInventorySemanticHash(inventory)
}

// computeInventorySemanticHash hashes every inventory field observed by claim
// materialization, graph evaluation, review fingerprinting, and diagnostics.
// Callers compute this once before publishing a cached inventory so cached
// inventories remain strictly immutable and race-free.
func computeInventorySemanticHash(inventory *artifactInventory) [32]byte {
  if inventory == nil {
    return [32]byte{}
  }
  hasher := sha256.New()
  writeHashString(hasher, string(inventory.Type))
  writeHashString(hasher, inventory.Address)
  writeHashString(hasher, inventory.Path)
  writeHashBool(hasher, inventory.LoadFailed)
  writeHashString(hasher, inventory.FailureBase)

  writeHashInt(hasher, len(inventory.Units))
  for _, unit := range inventory.Units {
    if unit == nil {
      writeHashBool(hasher, false)
      continue
    }
    writeHashBool(hasher, true)
    writeHashString(hasher, unit.ID)
    writeHashString(hasher, unit.ParentID)
    writeHashString(hasher, unit.Target)
    writeHashStringSlice(hasher, unit.Identity)
    writeHashStringSlice(hasher, unit.Aliases)
    writeHashString(hasher, string(unit.Type))
    writeHashString(hasher, unit.Symbol)
    writeHashString(hasher, unit.Path)
    writeHashInt(hasher, unit.Line)
    writeHashString(hasher, unit.Readable)
    writeHashString(hasher, unit.Hidden)
    writeHashBool(hasher, unit.ValueSpace)
    writeHashBool(hasher, unit.TypeSpace)
    writeHashString(hasher, unit.Digest)
  }

  writeHashInt(hasher, len(inventory.Declarations))
  for _, declaration := range inventory.Declarations {
    if declaration == nil {
      writeHashBool(hasher, false)
      continue
    }
    writeHashBool(hasher, true)
    writeHashString(hasher, declaration.ID)
    writeHashString(hasher, declaration.HostID)
    writeHashStringSlice(hasher, declaration.SemanticHostIDs)
    writeHashString(hasher, string(declaration.Type))
    writeHashString(hasher, string(declaration.Tag))
    writeHashString(hasher, declaration.Target)
    writeHashString(hasher, declaration.Reason)
    writeHashSymbolSet(hasher, declaration.Hosts)
    writeHashBool(hasher, declaration.ExclusionCarrier)
    writeHashString(hasher, declaration.Path)
    writeHashInt(hasher, declaration.Line)
    writeHashInt(hasher, declaration.Sequence)
  }

  writeHashInt(hasher, len(inventory.Reviews))
  for _, review := range inventory.Reviews {
    if review == nil {
      writeHashBool(hasher, false)
      continue
    }
    writeHashBool(hasher, true)
    writeHashStringSlice(hasher, review.SemanticHostIDs)
    writeHashString(hasher, string(review.Reviews))
    writeHashString(hasher, string(review.Type))
    writeHashString(hasher, review.Target)
    writeHashString(hasher, review.Fingerprint)
    writeHashString(hasher, review.Description)
    writeHashString(hasher, review.Path)
    writeHashInt(hasher, review.Line)
  }

  writeHashInt(hasher, len(inventory.Problems))
  for _, problem := range inventory.Problems {
    writeHashString(hasher, problem.Symbol)
    writeHashString(hasher, problem.Message)
  }
  writeHashStringSlice(hasher, inventory.Unreadable)

  var sum [32]byte
  copy(sum[:], hasher.Sum(nil))
  return sum
}

func writeHashInt(hasher hash.Hash, value int) {
  var buf [8]byte
  binary.LittleEndian.PutUint64(buf[:], uint64(value))
  hasher.Write(buf[:])
}

func writeHashBool(hasher hash.Hash, value bool) {
  if value {
    hasher.Write([]byte{1})
    return
  }
  hasher.Write([]byte{0})
}

func writeHashString(hasher hash.Hash, value string) {
  writeHashInt(hasher, len(value))
  hasher.Write([]byte(value))
}

func writeHashBytes(hasher hash.Hash, value []byte) {
  writeHashInt(hasher, len(value))
  hasher.Write(value)
}

func writeHashStringSlice(hasher hash.Hash, values []string) {
  writeHashInt(hasher, len(values))
  for _, value := range values {
    writeHashString(hasher, value)
  }
}

func writeHashSymbolSet(hasher hash.Hash, set symbolSet) {
  if len(set) == 0 {
    writeHashInt(hasher, 0)
    return
  }
  keys := make([]string, 0, len(set))
  for key, active := range set {
    if active {
      keys = append(keys, key)
    }
  }
  sort.Strings(keys)
  writeHashStringSlice(hasher, keys)
}
