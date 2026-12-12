package evidence

import (
  "container/list"
  "crypto/sha256"
  "sync"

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

type cachedSourcePath struct {
  directory   string
  physicalDir string
  resolved    string
}

type typeScriptProjectBucket struct {
  project       string
  live          map[typeScriptInventoryKey]*artifactInventory
  previous      map[typeScriptInventoryKey]*artifactInventory
  livePaths     map[*shimast.SourceFile]cachedSourcePath
  previousPaths map[*shimast.SourceFile]cachedSourcePath
}

func newTypeScriptInventoryCache() *typeScriptInventoryCache {
  return newTypeScriptInventoryCacheWithLimit(typeScriptProjectCacheLimit)
}

func newTypeScriptInventoryCacheWithLimit(limit int) *typeScriptInventoryCache {
  if limit <= 0 {
    limit = typeScriptProjectCacheLimit
  }
  return &typeScriptInventoryCache{
    limit:    limit,
    projects: map[string]*list.Element{},
    order:    list.New(),
  }
}

type typeScriptInventoryCache struct {
  mutex    sync.Mutex
  limit    int
  projects map[string]*list.Element
  order    *list.List
}

// bucketLocked returns the two-generation bucket for one project key, creating
// it and evicting the least-recently-used project when the cap is reached.
// Caller must hold cache.mutex.
func (cache *typeScriptInventoryCache) bucketLocked(project string) *typeScriptProjectBucket {
  if element, exists := cache.projects[project]; exists {
    cache.order.MoveToBack(element)
    return element.Value.(*typeScriptProjectBucket)
  }
  if cache.order.Len() >= cache.limit {
    if oldest := cache.order.Front(); oldest != nil {
      cache.order.Remove(oldest)
      delete(cache.projects, oldest.Value.(*typeScriptProjectBucket).project)
    }
  }
  bucket := &typeScriptProjectBucket{
    project:   project,
    live:      map[typeScriptInventoryKey]*artifactInventory{},
    livePaths: map[*shimast.SourceFile]cachedSourcePath{},
  }
  cache.projects[project] = cache.order.PushBack(bucket)
  return bucket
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
  bucket.live = map[typeScriptInventoryKey]*artifactInventory{}
  bucket.previousPaths = bucket.livePaths
  bucket.livePaths = map[*shimast.SourceFile]cachedSourcePath{}
}

// lookupSourcePath returns a cached resolved path for an unchanged SourceFile
// whose parent directory still resolves to the same physical directory.
func (cache *typeScriptInventoryCache) lookupSourcePath(
  project string,
  file *shimast.SourceFile,
  directory string,
  physicalDir string,
) (string, bool) {
  if cache == nil || file == nil {
    return "", false
  }
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  bucket := cache.bucketLocked(project)
  if entry, hit := bucket.livePaths[file]; hit &&
    entry.directory == directory &&
    entry.physicalDir == physicalDir {
    return entry.resolved, true
  }
  if entry, hit := bucket.previousPaths[file]; hit &&
    entry.directory == directory &&
    entry.physicalDir == physicalDir {
    bucket.livePaths[file] = entry
    return entry.resolved, true
  }
  return "", false
}

// storeSourcePath records one resolved path in the project's live generation.
func (cache *typeScriptInventoryCache) storeSourcePath(
  project string,
  file *shimast.SourceFile,
  directory string,
  physicalDir string,
  resolved string,
) {
  if cache == nil || file == nil {
    return
  }
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  bucket := cache.bucketLocked(project)
  bucket.livePaths[file] = cachedSourcePath{
    directory:   directory,
    physicalDir: physicalDir,
    resolved:    resolved,
  }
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
// two-generation bucket, scanning only on a miss.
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
  if inventory, hit := bucket.live[key]; hit {
    cache.mutex.Unlock()
    return inventory
  }
  if inventory, hit := bucket.previous[key]; hit {
    bucket.live[key] = inventory
    cache.mutex.Unlock()
    return inventory
  }
  cache.mutex.Unlock()

  // Scanning happens outside the lock. Two projects that share a file may
  // scan it twice on the same cycle, which costs one redundant walk and keeps
  // an unrelated project's rebuild from waiting on this one.
  inventory := scanTypeScriptInventoryAt(address, file)
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  bucket = cache.bucketLocked(project)
  if existing, hit := bucket.live[key]; hit {
    return existing
  }
  bucket.live[key] = inventory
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
  mutex   sync.Mutex
  limit   int
  entries map[diskTypeScriptInventoryKey]*list.Element
  order   *list.List
}

func newDiskTypeScriptInventoryCache() *diskTypeScriptInventoryCache {
  return newDiskTypeScriptInventoryCacheWithLimit(diskTypeScriptCacheLimit)
}

func newDiskTypeScriptInventoryCacheWithLimit(limit int) *diskTypeScriptInventoryCache {
  if limit <= 0 {
    limit = diskTypeScriptCacheLimit
  }
  return &diskTypeScriptInventoryCache{
    limit:   limit,
    entries: map[diskTypeScriptInventoryKey]*list.Element{},
    order:   list.New(),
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
  cache.mutex.Lock()
  if element, hit := cache.entries[key]; hit {
    cache.order.MoveToBack(element)
    inventory := element.Value.(*diskTypeScriptCacheEntry).inventory
    cache.mutex.Unlock()
    return inventory
  }
  cache.mutex.Unlock()

  file := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: fileName},
    string(content),
    kind,
  )
  if file == nil {
    return nil
  }
  inventory := scanTypeScriptInventoryAt(typeScriptModuleAddress(display, identity), file)

  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  if element, hit := cache.entries[key]; hit {
    cache.order.MoveToBack(element)
    return element.Value.(*diskTypeScriptCacheEntry).inventory
  }
  if cache.order.Len() >= cache.limit {
    if oldest := cache.order.Front(); oldest != nil {
      cache.order.Remove(oldest)
      delete(cache.entries, oldest.Value.(*diskTypeScriptCacheEntry).key)
    }
  }
  element := cache.order.PushBack(&diskTypeScriptCacheEntry{
    key:       key,
    inventory: inventory,
  })
  cache.entries[key] = element
  return inventory
}
