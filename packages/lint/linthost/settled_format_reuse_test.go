package linthost

import (
  "encoding/json"
  "testing"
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
