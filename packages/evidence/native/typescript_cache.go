package evidence

import (
  "crypto/sha256"
  "strings"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// typeScriptProjectCacheLimit caps how many distinct projects retain warm
// two-generation TypeScript inventory buckets concurrently in one resident
// process. Workspace single-Program runs check several sibling projects in
// sequence; keeping per-project generations prevents project switches from
// evicting every sibling before its next cycle, while LRU eviction bounds
// memory across long sessions with transient projects.
const typeScriptProjectCacheLimit = 64

// diskTypeScriptCacheLimit bounds the content-addressed cache for TypeScript
// files parsed from disk (installed packages and rooted references outside the
// active Program).
const diskTypeScriptCacheLimit = 512

// typeScriptInventories remembers a scanned file for as long as the host keeps
// handing back the same parsed source.
//
// Scanning the Program into inventories is the single largest cost of a graph
// rebuild, and a watch cycle repeats it after every keystroke for every file —
// including the thousands the edit did not touch. The compiler already answers
// which files changed: it reuses the `*ast.SourceFile` of an unchanged file and
// produces a new one for an edited file, so the pointer is both the cheapest
// and the most exact key available. A scan can never be served for content the
// host no longer holds.
//
// This is the rule's own memory rather than host state, the same standing the
// Swagger and Prisma caches have. The mutex is there because a resident host
// may hold several projects at once.
//
// Two generations are kept per project. On each project's cycle only that
// project's live generation becomes its previous one and a fresh live
// generation starts, so a single-Program workspace checking several sibling
// projects sequentially keeps every project warm while each project's resident
// memory stays bounded by twice its file set rather than growing with the
// session's edit count.
var typeScriptInventories = newTypeScriptInventoryCache()

// diskTypeScriptInventories remembers parsed and scanned TypeScript files read
// from disk by `typeScriptLoader.parse`, keyed by parse identity and SHA-256
// content digest. Callers still read raw bytes through `evidenceInputReader`
// first so host input observation remains exact.
var diskTypeScriptInventories = newDiskTypeScriptInventoryCache()

// typeScriptInventoryKey identifies one scan. Both the unit address and display
// path belong to its result. Root aliases can share unit IDs while a file has
// different project-relative paths; reusing the old path can read another file.
type typeScriptInventoryKey struct {
  address string
  display string
  file    *shimast.SourceFile
}

type typeScriptProjectBucket struct {
  project  string
  live     typeScriptGeneration
  previous typeScriptGeneration
}

// typeScriptGeneration holds the inventories one cycle used.
type typeScriptGeneration struct {
  addressed map[typeScriptInventoryKey]*artifactInventory
  // sources holds one inventory of each file, whichever address it has.
  sources map[*shimast.SourceFile]*artifactInventory
}

func newTypeScriptGeneration() typeScriptGeneration {
  return typeScriptGeneration{
    addressed: map[typeScriptInventoryKey]*artifactInventory{},
    sources:   map[*shimast.SourceFile]*artifactInventory{},
  }
}

func (generation typeScriptGeneration) keep(key typeScriptInventoryKey, inventory *artifactInventory) {
  generation.addressed[key] = inventory
  generation.sources[key.file] = inventory
}

func newTypeScriptInventoryCache() *typeScriptInventoryCache {
  return newTypeScriptInventoryCacheWithLimit(typeScriptProjectCacheLimit)
}

func newTypeScriptInventoryCacheWithLimit(limit int) *typeScriptInventoryCache {
  return &typeScriptInventoryCache{
    lruCache: newLRUCache(limit, typeScriptProjectCacheLimit, func(bucket *typeScriptProjectBucket) string {
      return bucket.project
    }),
  }
}

type typeScriptInventoryCache struct {
  lruCache[string, *typeScriptProjectBucket]
  // scans counts the source trees that were walked.
  scans atomic.Int64
}

// bucketLocked returns the two-generation bucket for one project key, creating
// it and evicting the least-recently-used project when the cap is reached.
// Caller must hold cache.mutex.
//
// The graph names a project with the separators of the system and the module
// loader with slashes. Both have to reach one bucket: one that no cycle begins
// would keep every edited source.
func (cache *typeScriptInventoryCache) bucketLocked(project string) *typeScriptProjectBucket {
  project = strings.ReplaceAll(project, "\\", "/")
  return cache.getOrCreateLocked(project, func() *typeScriptProjectBucket {
    return &typeScriptProjectBucket{project: project, live: newTypeScriptGeneration()}
  })
}

// beginCycle retires the default project bucket's previous generation and
// starts a new live one.
func (cache *typeScriptInventoryCache) beginCycle() {
  cache.beginProjectCycle("")
}

// beginProjectCycle retires only the named project's previous generation and
// starts a new live one, leaving every sibling project's cache intact.
func (cache *typeScriptInventoryCache) beginProjectCycle(project string) {
  if cache == nil {
    return
  }
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  bucket := cache.bucketLocked(project)
  bucket.previous = bucket.live
  bucket.live = newTypeScriptGeneration()
}

// scan returns the inventory of one parsed source in the default bucket,
// scanning it only when this exact source has not been scanned under this
// address recently.
func (cache *typeScriptInventoryCache) scan(
  address artifactAddress,
  file *shimast.SourceFile,
) *artifactInventory {
  return cache.scanForProject("", address, file)
}

// scanForProject returns the inventory of one parsed source within a project's
// two-generation bucket. A miss walks the source only when no other address of
// it was scanned.
func (cache *typeScriptInventoryCache) scanForProject(
  project string,
  address artifactAddress,
  file *shimast.SourceFile,
) *artifactInventory {
  if cache == nil || file == nil {
    return scanTypeScriptInventoryAt(address, file)
  }
  key := typeScriptInventoryKey{address: address.Key, display: address.Display, file: file}
  cache.mutex.Lock()
  bucket := cache.bucketLocked(project)
  if inventory, hit := bucket.live.addressed[key]; hit {
    cache.mutex.Unlock()
    return inventory
  }
  if inventory, hit := bucket.previous.addressed[key]; hit {
    bucket.live.keep(key, inventory)
    cache.mutex.Unlock()
    return inventory
  }
  scanned := bucket.live.sources[file]
  if scanned == nil {
    scanned = bucket.previous.sources[file]
  }
  cache.mutex.Unlock()

  // Scanning happens outside the lock. Two projects that share a file may
  // scan it twice on the same cycle, which costs one redundant walk and keeps
  // an unrelated project's rebuild from waiting on this one.
  var inventory *artifactInventory
  if scanned != nil && scanned.Address != "" && address.Key != "" {
    inventory = readdressTypeScriptInventory(scanned, address)
  } else {
    cache.scans.Add(1)
    inventory = scanTypeScriptInventoryAt(address, file)
  }
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  bucket = cache.bucketLocked(project)
  if existing, hit := bucket.live.addressed[key]; hit {
    return existing
  }
  bucket.live.keep(key, inventory)
  return inventory
}

type diskTypeScriptInventoryKey struct {
  fileName   string
  scriptKind shimcore.ScriptKind
  display    string
  identity   string
  digest     [32]byte
}

type diskTypeScriptCacheEntry struct {
  key       diskTypeScriptInventoryKey
  inventory *artifactInventory
}

type diskTypeScriptInventoryCache struct {
  lruCache[diskTypeScriptInventoryKey, *diskTypeScriptCacheEntry]
}

func newDiskTypeScriptInventoryCache() *diskTypeScriptInventoryCache {
  return newDiskTypeScriptInventoryCacheWithLimit(diskTypeScriptCacheLimit)
}

func newDiskTypeScriptInventoryCacheWithLimit(limit int) *diskTypeScriptInventoryCache {
  return &diskTypeScriptInventoryCache{
    lruCache: newLRUCache(limit, diskTypeScriptCacheLimit, func(entry *diskTypeScriptCacheEntry) diskTypeScriptInventoryKey {
      return entry.key
    }),
  }
}

// parseAndScan parses and scans raw disk TypeScript bytes, reusing a cached
// immutable inventory whenever the exact parse options, address identity, and
// SHA-256 content digest match.
func (cache *diskTypeScriptInventoryCache) parseAndScan(
  fileName shimtspath.RootedFilePath,
  kind shimcore.ScriptKind,
  display string,
  identity string,
  content []byte,
) *artifactInventory {
  if cache == nil {
    file := shimparser.ParseSourceFile(
      shimast.SourceFileParseOptions{FileName: fileName},
      string(content),
      kind,
    )
    if file == nil {
      return nil
    }
    return scanTypeScriptInventoryAt(typeScriptModuleAddress(display, identity), file)
  }
  key := diskTypeScriptInventoryKey{
    fileName:   string(fileName),
    scriptKind: kind,
    display:    display,
    identity:   identity,
    digest:     sha256.Sum256(content),
  }
  if entry, hit := cache.get(key); hit {
    return entry.inventory
  }

  file := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: fileName},
    string(content),
    kind,
  )
  if file == nil {
    return nil
  }
  inventory := scanTypeScriptInventoryAt(typeScriptModuleAddress(display, identity), file)
  return cache.putIfAbsent(key, &diskTypeScriptCacheEntry{
    key:       key,
    inventory: inventory,
  }).inventory
}
