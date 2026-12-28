package linthost

import (
  "encoding/json"
  "testing"
)

// TestFormatCommandResolverVariantsReplaceBareOptionsWithReachableDefaults
// verifies eager validation stays aligned with runtime binding.
//
// A nil inner payload is not reachable when the format command supplies a
// synthetic default, so RuleOptionsVariants must return the default alone.
//
//  1. Build a resolver whose inner config disables format/semi and whose
//     default options carry `{"prefer":"always"}`.
//  2. Ask for the option variants of format/semi.
//  3. Assert exactly the one default payload is returned, and the same one for
//     the file-agnostic lookup.
//  4. Ask a resolver without defaults, and require the configured payload.
//
// @evidence contracts/testing.md#behavioral-verification formatCommandResolver.RuleOptionsVariants must expose exactly the reachable always-semi default instead of a bare disabled inner payload.
// @evidence contracts/testing.md#independent-expectations The literal one-element JSON default is authored in the resolver fixture and is the only reachable command option by contract.
// @evidence contracts/testing.md#distinguishing-cases A disabled inner rule with configured command defaults exercises replacement, and a configured rule without defaults keeps its own payload; the matching-entry sibling checks scoped runtime tuples.
// @evidence contracts/testing.md#execution-ownership TestFormatCommandResolverVariantsReplaceBareOptionsWithReachableDefaults is a public format unit selected by the lint semantic-unit Evidence claim. It calls the resolver directly on authored entries in the shared Go process, without consumer installation, building a native product artifact or starting a product host.
func TestFormatCommandResolverVariantsReplaceBareOptionsWithReachableDefaults(t *testing.T) {
  resolver := formatCommandResolver{
    inner: RuleConfig{"format/semi": SeverityOff},
    defaultOptions: RuleOptionsMap{
      "format/semi": json.RawMessage(`{"prefer":"always"}`),
    },
  }
  variants := resolver.RuleOptionsVariants("format/semi")
  if len(variants) != 1 || string(variants[0]) != `{"prefer":"always"}` {
    t.Fatalf("validation variants do not match reachable defaults: %q", variants)
  }
  if raw := resolver.RuleOptions("format/semi"); string(raw) != `{"prefer":"always"}` {
    t.Errorf("the default options are %q", raw)
  }

  const configured = `{"prefer":"never"}`
  authored := newConfiguredFormatCommandResolver(InlineRuleResolver{
    Rules:   RuleConfig{"format/semi": SeverityWarn},
    Options: RuleOptionsMap{"format/semi": json.RawMessage(configured)},
  })
  if variants := authored.RuleOptionsVariants("format/semi"); len(variants) != 1 || string(variants[0]) != configured {
    t.Errorf("the variants of a configured rule are %q", variants)
  }
  if raw := authored.RuleOptions("format/semi"); string(raw) != configured {
    t.Errorf("the options of a configured rule are %q", raw)
  }
}
