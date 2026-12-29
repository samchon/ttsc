package evidence

import (
  "crypto/sha256"
  "encoding/binary"
  "encoding/json"
  "hash"
  "sort"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// graphEvalCacheLimit bounds the projects whose latest graph-evaluation
// diagnostics stay although no recent round checked them.
const graphEvalCacheLimit = 64

type graphEvalCacheEntry struct {
  digest      [32]byte
  diagnostics graphDiagnostics
  proof       *graphEvaluationProof
}

// graphEvalCache remembers the latest `materializeClaimStates` +
// `evaluateEvidenceGraph` diagnostics per project key, keyed by a structural
// SHA-256 digest of configuration, pre-evaluation diagnostics, and every
// materialized inventory's immutable semantic hash. A nil cache holds nothing.
//
// In a single-Program workspace checking several projects after a single-file
// edit, untouched sibling projects — and even the edited project when the edit
// touched only non-contract implementation text — produce identical inventory
// semantic hashes and short-circuit full claim materialization and evaluation.
// A TypeScript reference and a link target also read the Program and the disk
// through the loader; the entry's proof records those reads and repeats them.
// Only diagnostics (strings and severities) and that proof are stored, and the
// proof refers to sources weakly.
type graphEvalCache struct {
  lruCache[string, *graphEvalCacheEntry]
}

func newGraphEvalCache(rounds ...*checkRounds) *graphEvalCache {
  return newGraphEvalCacheWithLimit(graphEvalCacheLimit, rounds...)
}

func newGraphEvalCacheWithLimit(limit int, rounds ...*checkRounds) *graphEvalCache {
  return &graphEvalCache{
    lruCache: newLRUCache[string, *graphEvalCacheEntry](limit, rounds...),
  }
}

func (cache *graphEvalCache) lookup(project string, digest [32]byte) (graphDiagnostics, *graphEvaluationProof, bool) {
  if cache == nil {
    return nil, nil, false
  }
  entry, exists := cache.get(project)
  if !exists || entry.digest != digest {
    return nil, nil, false
  }
  return append(graphDiagnostics(nil), entry.diagnostics...), entry.proof, true
}

func (cache *graphEvalCache) store(project string, digest [32]byte, diagnostics graphDiagnostics, proof *graphEvaluationProof) {
  if cache == nil {
    return
  }
  cache.put(project, &graphEvalCacheEntry{
    digest:      digest,
    diagnostics: append(graphDiagnostics(nil), diagnostics...),
    proof:       proof,
  })
}

func graphEvaluationDigest(
  root string,
  severity rule.Severity,
  rawOptions json.RawMessage,
  preDiagnostics graphDiagnostics,
  inventories graphInventories,
) [32]byte {
  hasher := sha256.New()
  writeHashString(hasher, root)
  writeHashInt(hasher, int(severity))
  writeHashBytes(hasher, rawOptions)
  canonicalDiagnostics := preDiagnostics.canonical()
  writeHashInt(hasher, len(canonicalDiagnostics))
  for _, diagnostic := range canonicalDiagnostics {
    writeHashInt(hasher, int(diagnostic.Severity))
    writeHashString(hasher, diagnostic.Message)
  }
  writeInventoryMapHash(hasher, inventories.TypeScript)
  writeInventoryMapHash(hasher, inventories.Markdown)
  writeInventoryMapHash(hasher, inventories.Prisma)
  writeInventoryMapHash(hasher, inventories.Swagger)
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

  writeHashImports(hasher, inventory.Imports)

  var sum [32]byte
  copy(sum[:], hasher.Sum(nil))
  return sum
}

func writeHashImports(hasher hash.Hash, imports map[string]importBinding) {
  if len(imports) == 0 {
    writeHashInt(hasher, 0)
    return
  }
  keys := make([]string, 0, len(imports))
  for key := range imports {
    keys = append(keys, key)
  }
  sort.Strings(keys)
  writeHashInt(hasher, len(keys))
  for _, key := range keys {
    binding := imports[key]
    writeHashString(hasher, key)
    writeHashString(hasher, binding.Local)
    writeHashString(hasher, binding.Specifier)
    writeHashString(hasher, binding.Imported)
    writeHashBool(hasher, binding.Namespace)
    writeHashBool(hasher, binding.TypeOnly)
  }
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
