package linthost

import (
  "encoding/json"
  "testing"
)

// TestBoundaryRulesShareTheKeyOfEqualElements verifies that boundary rules with
// the same elements share the key of a classification, whatever their policies.
//
// The key decides which rules reuse the classification of a file. One that
// covered the policies too would classify each file once per rule, and one that
// left out a part of an element would give a rule the elements of another.
//
//  1. Decode the options of three rules with equal elements and other policies.
//  2. Require one key for the three.
//  3. Alter the type, the pattern, the entry or the private files of one
//     element, and require another key each time.
//
// @evidence contracts/testing.md#behavioral-verification The option caches of the rules decode the payloads and the keys of their compiled elements are compared.
// @evidence contracts/testing.md#independent-expectations Equal authored elements require one key, and each authored difference another one; no digest is spelled out.
// @evidence contracts/testing.md#distinguishing-cases Three policies over equal elements stand beside four lists that differ in one part of one element.
// @evidence contracts/testing.md#execution-ownership The options are decoded in the lint Go process without a file or a Program.
func TestBoundaryRulesShareTheKeyOfEqualElements(t *testing.T) {
  const elements = `"elements":[{"type":"app","pattern":"src/app/**"},{"type":"shared","pattern":"src/shared/**","entry":["index.ts"],"private":["internal/**"]}]`
  decode := func(options string) string {
    t.Helper()
    decoded, err := boundariesOptionsCache.get(json.RawMessage(options))
    if err != nil {
      t.Fatal(err)
    }
    return decoded.compiled.key
  }
  key := decode(`{` + elements + `,"default":"disallow","rules":[{"from":"app","allow":["shared"]}]}`)
  if other := decode(`{` + elements + `}`); key == "" || other != key {
    t.Errorf("equal elements without a policy have the key %q, want %q", other, key)
  }
  dependencies, err := boundaryDependenciesOptionsCache.get(json.RawMessage(`{` + elements + `,"policies":[{"from":"app","allow":"shared"}]}`))
  if err != nil {
    t.Fatal(err)
  }
  if dependencies.compiled.key != key {
    t.Errorf("boundaries/dependencies has the key %q for equal elements, want %q", dependencies.compiled.key, key)
  }
  for _, shared := range []string{
    `{"type":"common","pattern":"src/shared/**","entry":["index.ts"],"private":["internal/**"]}`,
    `{"type":"shared","pattern":"src/common/**","entry":["index.ts"],"private":["internal/**"]}`,
    `{"type":"shared","pattern":"src/shared/**","entry":["public.ts"],"private":["internal/**"]}`,
    `{"type":"shared","pattern":"src/shared/**","entry":["index.ts"],"private":["own/**"]}`,
  } {
    if decode(`{"elements":[{"type":"app","pattern":"src/app/**"},`+shared+`]}`) == key {
      t.Errorf("%s has the key of other elements", shared)
    }
  }
}
