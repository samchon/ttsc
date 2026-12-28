package linthost

import (
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "sync"
)

const defaultRuleOptionsCacheLimit = 256

// makeRoom removes one entry of a full map before key joins it, so a long-lived
// resident process cannot retain unbounded memory.
//
// Go starts a range at a random entry. A command asks for the same keys in the
// same order on every pass, so once their number exceeds the limit, emptying the
// map or removing the oldest entry would leave no later request a hit.
func makeRoom[K comparable, V any](entries map[K]V, key K, limit int) {
  if len(entries) < limit {
    return
  }
  if _, held := entries[key]; held {
    return
  }
  for victim := range entries {
    delete(entries, victim)
    return
  }
}

// boundedMap is a concurrency-safe cache keyed by K that holds at most limit
// entries. Computations passed to getOrCompute run outside the write lock.
type boundedMap[K comparable, V any] struct {
  limit   int
  mu      sync.RWMutex
  entries map[K]V
}

func newBoundedMap[K comparable, V any](limit int) *boundedMap[K, V] {
  if limit <= 0 {
    limit = defaultRuleOptionsCacheLimit
  }
  return &boundedMap[K, V]{limit: limit}
}

func (m *boundedMap[K, V]) get(key K) (V, bool) {
  m.mu.RLock()
  value, ok := m.entries[key]
  m.mu.RUnlock()
  return value, ok
}

func (m *boundedMap[K, V]) set(key K, value V) {
  m.mu.Lock()
  if m.entries == nil {
    m.entries = make(map[K]V)
  }
  makeRoom(m.entries, key, m.limit)
  m.entries[key] = value
  m.mu.Unlock()
}

func (m *boundedMap[K, V]) getOrCompute(key K, compute func() V) V {
  if value, ok := m.get(key); ok {
    return value
  }
  value := compute()
  m.set(key, value)
  return value
}

type ruleOptionsCacheEntry[T any] struct {
  value T
  err   error
}

// ruleOptionsCache memoizes immutable decoded rule options keyed by raw JSON
// bytes. Empty payloads reuse a sync.Once default with no mutex or map probe.
// Non-empty lookups index directly with string(raw) so Go's compiler avoids
// allocating a string copy on cache hits. Stored values must be treated as
// read-only by every caller.
type ruleOptionsCache[T any] struct {
  parse       func(json.RawMessage) (T, error)
  limit       int
  defaultOnce sync.Once
  defaultVal  T
  defaultErr  error
  mu          sync.RWMutex
  entries     map[string]ruleOptionsCacheEntry[T]
}

func newRuleOptionsCache[T any](parse func(json.RawMessage) (T, error)) *ruleOptionsCache[T] {
  return &ruleOptionsCache[T]{
    parse: parse,
    limit: defaultRuleOptionsCacheLimit,
  }
}

func newJSONOptionsCache[T any](defaults func() T) *ruleOptionsCache[T] {
  return newRuleOptionsCache(func(raw json.RawMessage) (T, error) {
    var out T
    if defaults != nil {
      out = defaults()
    }
    if len(raw) == 0 {
      return out, nil
    }
    if err := json.Unmarshal(raw, &out); err != nil {
      var fallback T
      if defaults != nil {
        fallback = defaults()
      }
      return fallback, err
    }
    return out, nil
  })
}

func (c *ruleOptionsCache[T]) get(raw json.RawMessage) (T, error) {
  if len(raw) == 0 {
    c.defaultOnce.Do(func() {
      c.defaultVal, c.defaultErr = c.parse(nil)
    })
    return c.defaultVal, c.defaultErr
  }
  c.mu.RLock()
  entry, ok := c.entries[string(raw)]
  c.mu.RUnlock()
  if ok {
    return entry.value, entry.err
  }
  value, err := c.parse(raw)
  c.mu.Lock()
  if c.entries == nil {
    c.entries = make(map[string]ruleOptionsCacheEntry[T])
  }
  makeRoom(c.entries, string(raw), c.limit)
  c.entries[string(raw)] = ruleOptionsCacheEntry[T]{value: value, err: err}
  c.mu.Unlock()
  return value, err
}

// decodeStrictJSON decodes the one JSON value of raw into out. It refuses a field
// that out does not have and a second value.
func decodeStrictJSON(raw json.RawMessage, out any) error {
  decoder := json.NewDecoder(bytes.NewReader(raw))
  decoder.DisallowUnknownFields()
  if err := decoder.Decode(out); err != nil {
    return err
  }
  if err := decoder.Decode(&struct{}{}); err != io.EOF {
    if err == nil {
      return fmt.Errorf("multiple JSON values")
    }
    return err
  }
  return nil
}

// decodedRuleOptions is what a Context keeps of its decoded payload. The owner
// tells apart two caches a rule may decode the same payload with.
type decodedRuleOptions[T any] struct {
  owner *ruleOptionsCache[T]
  entry ruleOptionsCacheEntry[T]
}

// getForContext returns the decoded options of one bound rule. A rule asks at
// every node it visits, while the payload of its Context never changes, so only
// the first request hashes the payload and takes the shared lock.
func (c *ruleOptionsCache[T]) getForContext(ctx *Context) (T, error) {
  if ctx == nil || len(ctx.Options) == 0 {
    return c.get(nil)
  }
  if decoded, ok := ctx.decodedOptions.(*decodedRuleOptions[T]); ok && decoded.owner == c {
    return decoded.entry.value, decoded.entry.err
  }
  value, err := c.get(ctx.Options)
  ctx.decodedOptions = &decodedRuleOptions[T]{owner: c, entry: ruleOptionsCacheEntry[T]{value: value, err: err}}
  return value, err
}
