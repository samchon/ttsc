package evidence

import (
  "encoding/json"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies cached graph config decoding isolates per-cycle severity and base
 * mutations and lineIndex matches lineAt across boundary offsets.
 *
 * Caching decoded graph configs avoids reparsing JSON and recompiling globs on
 * every watch cycle, so each checkout must receive independent claim and
 * reference slices. Binary-searched line indexes must likewise produce the
 * exact 1-based line numbers as linear scanning at boundaries.
 *
 *  1. Decode the same raw graph configuration twice through decodeGraphConfig.
 *  2. Mutate severities and bases on the first decoded config and assert the second decode retains unset severities and bases.
 *  3. Compare lineIndex.lineAt against lineAt across negative, zero, newline, and past-end offsets.
 *
 * @evidence contracts/testing.md#behavioral-verification Repeated decodeGraphConfig calls return unmutated Claim/Reference slices after the first result is mutated by resolveGraphSeverities and resolveGraphBases, and lineIndex.lineAt agrees with lineAt on every tested offset.
 * @evidence contracts/testing.md#independent-expectations Freshly decoded configs are checked against zero-valued Base and Level fields and distinct root/severity inputs, while line numbers are checked against explicit literal line expectations and lineAt.
 * @evidence contracts/testing.md#distinguishing-cases Mutating both claim and nested reference slices catches shallow cloning bugs, and negative/zero/LF/EOF offsets catch off-by-one binary-search bounds.
 * @evidence contracts/testing.md#execution-ownership TestCachedGraphConfigIsolatesPerCycleMutations is a selectable native Go unit entry. It calls decodeGraphConfig, resolveGraphSeverities, resolveGraphBases, and newLineIndex in-process without disk I/O or compiler processes.
 */
func TestCachedGraphConfigIsolatesPerCycleMutations(t *testing.T) {
  raw := json.RawMessage(`{
    "claims": [
      {
        "name": "source",
        "type": "typescript",
        "files": ["src/**/*.ts"],
        "symbol": "function",
        "reference": {
          "type": "markdown",
          "files": ["docs/**/*.md"],
          "symbol": "h2"
        }
      }
    ]
  }`)

  cache := newGraphConfigCache()
  first, problems := cache.decode(raw)
  if len(problems) != 0 {
    t.Fatalf("first decode problems: %v", problems)
  }
  resolveGraphSeverities(&first, rule.SeverityWarn)
  resolveGraphBases(newMemoryProject("", nil).root, &first)
  first.Claims[0].References[0].Level = rule.SeverityOff

  second, problems := cache.decode(raw)
  if len(problems) != 0 {
    t.Fatalf("second decode problems: %v", problems)
  }
  if second.Claims[0].Level != 0 || second.Claims[0].Base.Absolute != "" {
    t.Fatalf("cached claim was mutated: level=%v base=%q", second.Claims[0].Level, second.Claims[0].Base.Absolute)
  }
  if second.Claims[0].References[0].Level != 0 || second.Claims[0].References[0].Base.Absolute != "" {
    t.Fatalf("cached reference was mutated: level=%v base=%q", second.Claims[0].References[0].Level, second.Claims[0].References[0].Base.Absolute)
  }

  content := "alpha\nbeta\n\ndelta"
  index := newLineIndex(content)
  offsets := []struct {
    offset int
    want   int
  }{
    {-5, 1},
    {0, 1},
    {5, 1},
    {6, 2},
    {10, 2},
    {11, 3},
    {12, 4},
    {len(content), 4},
    {len(content) + 10, 4},
  }
  for _, tc := range offsets {
    got := index.lineAt(tc.offset)
    if got != tc.want {
      t.Fatalf("lineIndex.lineAt(%d) = %d, want %d", tc.offset, got, tc.want)
    }
    if ref := lineAt(content, tc.offset); got != ref {
      t.Fatalf("lineIndex.lineAt(%d) = %d != lineAt = %d", tc.offset, got, ref)
    }
  }
}
