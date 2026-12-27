package linthost

import (
  "strings"
  "testing"
)

// TestRuleDocumentationURLsCoverTheBuiltinCorpus verifies every registered
// built-in rule derives a well-formed documentation URL, or none at all.
//
// The derivation is a handful of per-family string rules over the live registered names, so a
// single-rule spot check proves almost nothing: a family whose prefix is not
// handled silently yields no link, and a bad anchor transform breaks the
// supported URL shape. Sweeping the whole registry detects those derivation
// defects; it does not assert that remote pages or repository headings exist. `format` is the one family with no per-rule page, and
// pinning it as the ONLY unmapped family forces a deliberate decision whenever
// a new family is added.
//
//  1. Walk every registered rule that the ledger marks built-in.
//  2. Assert format rules map to nothing and all others map to their family's
//     documentation base.
//  3. Assert the three rules whose page lies elsewhere link to that page.
//  4. Assert website links anchor on the rule name lowercased with `/` removed.
//
// @evidence contracts/testing.md#behavioral-verification ruleDocumentationURL derives the exact authored core, Unicorn, TypeScript and website-family URL forms for every active built-in registration, while format rules deliberately return no URL; both mapped and unmapped populations must be nonempty.
// @evidence contracts/testing.md#independent-expectations The supported diagnostic documentation-link contract supplies literal base URLs, upstream suffix rules and website anchor grammar. Expectations do not read the product URL constants; anchor normalization mirrors the specified grammar and does not independently prove remote page existence.
// @evidence contracts/testing.md#distinguishing-cases Owns live built-in family routing, the three rules whose page their name does not lead to, deliberate format absence, authored lowercase/slash-free anchor expectations for that population, and nondegenerate mapped/unmapped counts. It does not add an uppercase control or contributor/retired-name provenance case.
// @evidence contracts/testing.md#execution-ownership TestRuleDocumentationURLsCoverTheBuiltinCorpus calls the actual URL resolver over runtime registrations in one Go unit process. It compares resolver return strings directly, without rendering diagnostic metadata or checking documentation, manifest or file existence, and starts no product host.
func TestRuleDocumentationURLsCoverTheBuiltinCorpus(t *testing.T) {
  upstreamBases := map[string]string{
    "unicorn":    "https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/",
    "typescript": "https://typescript-eslint.io/rules/",
  }

  // The pages that the plain name would miss.
  elsewhere := map[string]string{
    "no-empty-named-blocks":        "https://github.com/import-js/eslint-plugin-import/blob/main/docs/rules/no-empty-named-blocks.md",
    "prefer-for-of":                "https://typescript-eslint.io/rules/prefer-for-of",
    "typescript/no-array-for-each": "https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-for-each.md",
  }

  mapped, unmapped := 0, 0
  for _, name := range AllRuleNames() {
    if _, builtIn := builtInRuleCodes[name]; !builtIn {
      continue
    }
    got := ruleDocumentationURL(name)
    family, bare, prefixed := strings.Cut(name, "/")

    if family == "format" {
      if got != "" {
        t.Fatalf("format rule %q linked to %q, but no per-rule format page exists", name, got)
      }
      unmapped++
      continue
    }
    if got == "" {
      t.Fatalf("built-in rule %q derived no documentation URL; add its family to "+
        "websiteDocumentedRuleFamilies once website/src/content/docs/lint/rules/%s.mdx "+
        "documents it, or exclude the family deliberately", name, family)
    }
    mapped++
    if want, ok := elsewhere[name]; ok {
      if got != want {
        t.Fatalf("rule %q = %q, want %q", name, got, want)
      }
      delete(elsewhere, name)
      continue
    }

    switch {
    case !prefixed:
      if want := "https://eslint.org/docs/latest/rules/" + name; got != want {
        t.Fatalf("core rule %q = %q, want %q", name, got, want)
      }
    case upstreamBases[family] != "":
      want := upstreamBases[family] + bare
      if family == "unicorn" {
        want += ".md"
      }
      if got != want {
        t.Fatalf("%s rule %q = %q, want %q", family, name, got, want)
      }
    default:
      want := "https://ttsc.dev/docs/lint/rules/" + family + "#" +
        strings.ToLower(strings.ReplaceAll(name, "/", ""))
      if got != want {
        t.Fatalf("website rule %q = %q, want %q", name, got, want)
      }
      // The anchor is a github-slugger id: lowercase, no separator.
      _, anchor, _ := strings.Cut(got, "#")
      if anchor != strings.ToLower(anchor) || strings.Contains(anchor, "/") {
        t.Fatalf("website rule %q produced an unslugged anchor %q", name, anchor)
      }
    }
  }

  if len(elsewhere) != 0 {
    t.Fatalf("rules without a registration: %v", elsewhere)
  }
  if mapped == 0 || unmapped == 0 {
    t.Fatalf("corpus sweep degenerate: mapped=%d unmapped=%d", mapped, unmapped)
  }
}
