package linthost

import (
  "encoding/json"
  "slices"
  "testing"
)

// TestFormatCommandResolverReusesConfiguredRuleNames verifies the mixed fix
// resolver prepares one immutable roster for its file visits.
//
// 1. Configure two formatter options and one ordinary lint option.
// 2. Resolve two files and check that the configured rule roster is shared.
//
// @evidence contracts/testing.md#behavioral-verification The resolver used by the fix command promotes the two configured formatters for each file. Repeated roster reads retain the same slice storage after both actual ResolveRules calls.
// @evidence contracts/testing.md#independent-expectations The literal sorted format names and warn severities come from the authored options. Slice identity observes the retained result without a timing or allocation threshold.
// @evidence contracts/testing.md#distinguishing-cases An ordinary lint option stays outside the promoted roster. Two file resolutions distinguish reuse from building an equal replacement slice for each visit.
// @evidence contracts/testing.md#execution-ownership The test calls the mixed fix resolver and its file-resolution entry in the public Go unit population. It uses prepared config data and starts no native host or file walk.
func TestFormatCommandResolverReusesConfiguredRuleNames(t *testing.T) {
  resolver := newConfiguredFormatCommandResolver(InlineRuleResolver{
    Rules: RuleConfig{
      "format/semi":   SeverityOff,
      "format/quotes": SeverityOff,
    },
    Options: RuleOptionsMap{
      "format/semi":    json.RawMessage(`{"prefer":"always"}`),
      "format/quotes":  json.RawMessage(`{"prefer":"double"}`),
      "no-else-return": json.RawMessage(`{"allowElseIf":true}`),
    },
  })
  want := []string{"format/quotes", "format/semi"}
  first := resolver.formatOptionRuleNames()
  if !slices.Equal(first, want) {
    t.Fatalf("format roster = %v, want %v", first, want)
  }
  for _, file := range []string{"src/first.ts", "src/second.ts"} {
    resolved := resolver.ResolveRules(file)
    for _, rule := range want {
      if got := resolved.Rules.Severity(rule); got != SeverityWarn {
        t.Fatalf("%s severity in %s = %v, want warn", rule, file, got)
      }
    }
    next := resolver.formatOptionRuleNames()
    if !slices.Equal(next, first) || &next[0] != &first[0] {
      t.Fatalf("the resolver rebuilt its format roster after resolving %s", file)
    }
  }
}
