package linthost

import (
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
  "time"
)

type countedFormatResolver struct {
  InlineRuleResolver
  calls int
}

func (r *countedFormatResolver) ResolveRules(name string) ResolvedRuleConfig {
  r.calls++
  return r.InlineRuleResolver.ResolveRules(name)
}

// TestSettledFormatKeyReuse verifies the cost of caching a settled file.
//
//  1. Count resolutions for an ordinary walk without a store.
//  2. Cache the same text cold and read it warm.
//  3. Format a changed input and check which text becomes a hit.
//
// @evidence contracts/testing.md#behavioral-verification The single-file formatter selects and runs a semicolon rule and uses its real store.
// @evidence contracts/testing.md#independent-expectations The uncached walk gives the cost of formatting alone. Looking up one distinct text adds one resolution.
// @evidence contracts/testing.md#distinguishing-cases Cold and warm unchanged text and an actual edit distinguish avoided work from omitting the result key.
// @evidence contracts/testing.md#execution-ownership The resolver and all texts belong to this in-memory unit.
func TestSettledFormatKeyReuse(t *testing.T) {
  resolver := &countedFormatResolver{InlineRuleResolver: InlineRuleResolver{
    Rules:   RuleConfig{"format/semi": SeverityWarn},
    Options: RuleOptionsMap{"format/semi": json.RawMessage("{\"prefer\":\"always\"}")},
  }}
  engine := NewEngineWithResolver(resolver)
  run := func(store *settledFormats, text string) (formattedSource, int) {
    resolver.calls = 0
    formatter := fileFormatter{engine: engine, cycle: &cycleMemo{}, currentDirectory: "/src", settled: store}
    result := formatter.formatText("/src/a.ts", text)
    return result, resolver.calls
  }
  const settled = "const a = 1;\n"
  _, walks := run(nil, settled)
  store := newSettledFormats()
  if result, calls := run(store, settled); result.known || result.file != nil || calls != walks+1 {
    t.Errorf("cold file: known=%v resolutions=%d, want %d", result.known, calls, walks+1)
  }
  if result, calls := run(store, settled); !result.known || result.walks != 0 || calls != 1 {
    t.Errorf("warm file: known=%v resolutions=%d", result.known, calls)
  }
  store = newSettledFormats()
  const before = "const a = 1\n"
  if result, _ := run(store, before); result.known || result.text != settled {
    t.Fatalf("edit: known=%v text=%q", result.known, result.text)
  }
  if result, _ := run(store, settled); !result.known {
    t.Error("the edited text was not remembered")
  }
  if result, _ := run(store, before); result.known {
    t.Error("the unformatted input was remembered")
  }
}

// TestSettledFormatStoreOwnership verifies that only a project's own file is read and touched.
//
//  1. Read one stored key through the ordinary path and try a malformed file.
//  2. Put a link at either the project file or the enclosing directory.
//  3. Try the read and an unchanged save, then inspect the target's time.
//
// @evidence contracts/testing.md#behavioral-verification The store reads a real serialized key and marks an unchanged store as used.
// @evidence contracts/testing.md#independent-expectations A literal key, two distinct timestamps and the actual file type decide the expected results.
// @evidence contracts/testing.md#distinguishing-cases An ordinary store counts, malformed bytes do not, and neither kind of link grants ownership.
// @evidence contracts/testing.md#execution-ownership All files and link targets are temporary and owned by the unit.
func TestSettledFormatStoreOwnership(t *testing.T) {
  host, key := settledFormat{1}, settledFormat{2}
  data := append(host[:], key[:]...)
  old := time.Unix(1700000000, 0)
  now := old.Add(time.Hour)
  for _, mode := range []string{"ordinary", "malformed", "directory", "file"} {
    t.Run(mode, func(t *testing.T) {
      root := t.TempDir()
      target := filepath.Join(root, "own")
      store := newSettledFormats()
      store.host, store.path = host, target
      body := data
      if mode == "malformed" {
        body = data[:len(data)-1]
      }
      if err := os.WriteFile(target, body, 0600); err != nil {
        t.Fatal(err)
      }
      if err := os.Chtimes(target, old, old); err != nil {
        t.Fatal(err)
      }
      if mode == "file" || mode == "directory" {
        link := filepath.Join(t.TempDir(), "link")
        source := target
        store.path = link
        if mode == "directory" {
          source, store.path = root, filepath.Join(link, "own")
        }
        if err := os.Symlink(source, link); err != nil {
          t.Skipf("cannot create a link: %v", err)
        }
      }
      store.load()
      if hit := store.holds(key); hit != (mode == "ordinary") {
        t.Errorf("hit=%v", hit)
      }
      store.save(now)
      want := old
      if mode == "ordinary" {
        want = now
      }
      if info, err := os.Stat(target); err != nil || !info.ModTime().Equal(want) {
        t.Errorf("target after save: %v %v, want time %v", info, err, want)
      }
    })
  }
}
