package evidence

import (
  "container/list"
  "crypto/sha256"
  "sync"
)

// markdownCacheLimit bounds the parsed Markdown inventory cache so a resident
// host serving multiple projects cannot grow without end. Entries are evicted
// least-recently-used so active contract documents stay warm across cycles.
const markdownCacheLimit = 2048

// markdownInventories remembers scanned Markdown inventories by address and
// content digest across resident Check cycles.
//
// `scanMarkdownInventory` runs two full Goldmark CommonMark passes plus line
// masking and SHA-256 section digests on every file. A watch cycle after a
// TypeScript edit would otherwise re-parse every unchanged contract document in
// every project. Callers still read raw bytes through `evidenceInputReader`
// before consulting this cache so host input observations remain exact, and any
// single-byte edit changes the SHA-256 key and misses immediately.
var markdownInventories = newMarkdownInventoryCache()

type markdownInventoryKey struct {
  key      string
  relative string
  display  string
  digest   [32]byte
}

type markdownCacheEntry struct {
  key       markdownInventoryKey
  inventory *artifactInventory
}

type markdownInventoryCache struct {
  mutex   sync.Mutex
  limit   int
  entries map[markdownInventoryKey]*list.Element
  order   *list.List
}

func newMarkdownInventoryCache() *markdownInventoryCache {
  return newMarkdownInventoryCacheWithLimit(markdownCacheLimit)
}

func newMarkdownInventoryCacheWithLimit(limit int) *markdownInventoryCache {
  if limit <= 0 {
    limit = markdownCacheLimit
  }
  return &markdownInventoryCache{
    limit:   limit,
    entries: map[markdownInventoryKey]*list.Element{},
    order:   list.New(),
  }
}

// scan returns the immutable inventory for one Markdown document's bytes,
// scanning only when this exact address and content digest are not cached.
func (cache *markdownInventoryCache) scan(
  address artifactAddress,
  content []byte,
) *artifactInventory {
  if cache == nil {
    inventory, _ := scanMarkdownInventory(address, string(content))
    return inventory
  }
  key := markdownInventoryKey{
    key:      address.Key,
    relative: address.Relative,
    display:  address.Display,
    digest:   sha256.Sum256(content),
  }
  cache.mutex.Lock()
  if element, hit := cache.entries[key]; hit {
    cache.order.MoveToBack(element)
    inventory := element.Value.(*markdownCacheEntry).inventory
    cache.mutex.Unlock()
    return inventory
  }
  cache.mutex.Unlock()

  // Parsing runs outside the lock so concurrent checks of unrelated projects do
  // not block behind Goldmark work.
  inventory, _ := scanMarkdownInventory(address, string(content))

  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  if element, hit := cache.entries[key]; hit {
    cache.order.MoveToBack(element)
    return element.Value.(*markdownCacheEntry).inventory
  }
  if cache.order.Len() >= cache.limit {
    if oldest := cache.order.Front(); oldest != nil {
      cache.order.Remove(oldest)
      delete(cache.entries, oldest.Value.(*markdownCacheEntry).key)
    }
  }
  element := cache.order.PushBack(&markdownCacheEntry{
    key:       key,
    inventory: inventory,
  })
  cache.entries[key] = element
  return inventory
}
