package evidence

import "crypto/sha256"

// markdownCacheLimit bounds the parsed Markdown inventories that no recent round
// used, so a resident host serving multiple projects cannot grow without end.
const markdownCacheLimit = 2048

// markdownInventoryCache remembers scanned Markdown inventories by address and
// content digest across resident Check cycles. A nil cache scans directly.
//
// `scanMarkdownInventory` runs one or two full Goldmark CommonMark passes plus
// line masking and SHA-256 section digests on every file. A watch cycle after a
// TypeScript edit would otherwise re-parse every unchanged contract document in
// every project. Callers still read raw bytes through `evidenceInputReader`
// before consulting this cache so host input observations remain exact, and any
// single-byte edit changes the SHA-256 key and misses immediately.
type markdownInventoryKey struct {
  key      string
  relative string
  display  string
  digest   [32]byte
}

type markdownInventoryCache struct {
  lruCache[markdownInventoryKey, *artifactInventory]
}

func newMarkdownInventoryCache(rounds ...*checkRounds) *markdownInventoryCache {
  return newMarkdownInventoryCacheWithLimit(markdownCacheLimit, rounds...)
}

func newMarkdownInventoryCacheWithLimit(limit int, rounds ...*checkRounds) *markdownInventoryCache {
  return &markdownInventoryCache{
    lruCache: newLRUCache[markdownInventoryKey, *artifactInventory](limit, rounds...),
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
  if inventory, hit := cache.get(key); hit {
    return inventory
  }

  // Parsing runs outside the lock so concurrent checks of unrelated projects do
  // not block behind Goldmark work.
  inventory, _ := scanMarkdownInventory(address, string(content))
  return cache.putIfAbsent(key, inventory)
}
