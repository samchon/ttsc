package linthost

import (
  "encoding/json"
  "reflect"
  "strings"
  "testing"
)

// TestRuleNamesReachTheirEntries verifies that every resolver answers for both
// spellings of a rule, refuses two spellings of one, and answers for nothing.
//
// A config can write "eslint/no-var" for "no-var". A lookup that misses one of
// them turns the rule or its options off without a word, and two entries of one
// rule leave open which of them counts.
//
//  1. Look up severities and options under the stored and the other spelling, in
//     maps with and without the promise that their keys are canonical.
//  2. Give each resolver and the parser two spellings of one rule.
//  3. Ask the resolvers that hold no config, and a store that does not exist,
//     for everything a caller reads.
//  4. Parse rule maps that are malformed.
//
// @evidence contracts/testing.md#behavioral-verification The public lookups, ResolveProjectRules and ParseRulesWithOptions are called directly, and their answers and refusals are compared with literals.
// @evidence contracts/testing.md#independent-expectations The documented eslint/ prefix names the same rule, so both spellings have one severity and one payload, and the refusal names the two authored keys.
// @evidence contracts/testing.md#distinguishing-cases A canonical map may answer a miss at once, while a map without that promise is searched, so a stored prefix is found in one only. An absent rule is off in both.
// @evidence contracts/testing.md#execution-ownership Pure lookups on authored values in this Go process. No file, engine or command takes part.
func TestRuleNamesReachTheirEntries(t *testing.T) {
  options := json.RawMessage(`{"props":true}`)
  for _, stored := range []struct {
    name      string
    canonical bool
    asked     string
    severity  Severity
    options   string
  }{
    {"no-var", true, "no-var", SeverityError, string(options)},
    {"no-var", true, "eslint/no-var", SeverityError, string(options)},
    {"no-var", false, "eslint/no-var", SeverityError, string(options)},
    {"eslint/no-var", false, "no-var", SeverityError, string(options)},
    {"no-var", true, "no-eval", SeverityOff, ""},
    {"no-var", false, "no-eval", SeverityOff, ""},
  } {
    resolved := ResolvedRuleConfig{
      Rules:         RuleConfig{stored.name: SeverityError},
      Options:       RuleOptionsMap{stored.name: options},
      canonicalKeys: stored.canonical,
    }
    if severity, raw := resolved.ruleSeverity(stored.asked), resolved.RuleOptions(stored.asked); severity != stored.severity || string(raw) != stored.options {
      t.Errorf("%s in a map of %s (canonical %t): %v and %s", stored.asked, stored.name, stored.canonical, severity, raw)
    }
  }
  if severity := (ResolvedRuleConfig{}).ruleSeverity("no-var"); severity != SeverityOff {
    t.Errorf("a config without rules has no-var at %v", severity)
  }
  inline := InlineRuleResolver{Rules: RuleConfig{"no-var": SeverityError}, Options: RuleOptionsMap{"no-var": options}}
  if raw := inline.RuleOptions("eslint/no-var"); string(raw) != string(options) {
    t.Errorf("the inline options of eslint/no-var are %s", raw)
  }

  twice := RuleConfig{"no-var": SeverityError, "eslint/no-var": SeverityError}
  const refusal = `@ttsc/lint: rule keys "eslint/no-var" and "no-var" both resolve to "no-var"; declare each rule once`
  for name, resolve := range map[string]func() error{
    "a flat config": func() error {
      _, err := twice.ResolveProjectRules(nil)
      return err
    },
    "inline severities": func() error {
      _, err := InlineRuleResolver{Rules: twice}.ResolveProjectRules(nil)
      return err
    },
    "inline options": func() error {
      _, err := InlineRuleResolver{Options: RuleOptionsMap{"no-var": options, "eslint/no-var": options}}.ResolveProjectRules(nil)
      return err
    },
    "a bound config": func() error {
      _, err := bindProjectRuleResolver(twice)
      return err
    },
    "a parsed map": func() error {
      _, _, err := ParseRulesWithOptions(map[string]any{"no-var": "error", "eslint/no-var": "error"})
      return err
    },
  } {
    if err := resolve(); err == nil || err.Error() != refusal {
      t.Errorf("%s with two spellings: %v", name, err)
    }
  }

  bound, err := bindProjectRuleResolver(RuleConfig{"no-var": SeverityError})
  if err != nil {
    t.Fatal(err)
  }
  var absent *ConfigStore
  for name, resolver := range map[string]interface {
    ConfigPaths() []string
    ConfigDirectories() []string
    ConfigDirectoryEntries() map[string][]string
  }{
    "a config without a file": bound.(boundProjectRuleResolver),
    "no store":                absent,
  } {
    if paths, directories, entries := resolver.ConfigPaths(), resolver.ConfigDirectories(), resolver.ConfigDirectoryEntries(); paths != nil || directories != nil || entries != nil {
      t.Errorf("%s names the inputs %v, %v and %v", name, paths, directories, entries)
    }
  }
  if namespaces, rules := declaredPluginMetadataOf(bound); namespaces != nil || rules != nil {
    t.Errorf("a config without a file declares the plugins %v and %v", namespaces, rules)
  }
  resolved := absent.ResolveRules("main.ts")
  projects, err := absent.ResolveProjectRules([]string{"boundaries"})
  if len(resolved.Rules) != 0 || resolved.Ignored || resolved.OutOfScope || err != nil || !reflect.DeepEqual(projects, map[string]ProjectRuleSetting{"boundaries": {}}) ||
    len(absent.ActiveRuleNames()) != 0 || len(absent.EnabledRuleConfig()) != 0 || len(absent.Flatten()) != 0 ||
    absent.RuleOptions("no-var") != nil || absent.RuleOptionsVariants("no-var") != nil {
    t.Errorf("no store still decides %+v and %+v (%v)", resolved, projects, err)
  }
  if config, err := LoadRuleConfig(nil, "", ""); err != nil || len(config) != 0 {
    t.Errorf("no plugin entry has the rules %v (%v)", config, err)
  }

  for name, malformed := range map[string]struct {
    rules any
    want  string
  }{
    "a list":            {[]any{"no-var"}, `@ttsc/lint: "rules" must be an object, got []interface {}`},
    "an unknown level":  {map[string]any{"no-var": []any{"fatal"}}, `@ttsc/lint: rule "no-var": unknown severity "fatal" (want off | warn | warning | error)`},
    "an option no JSON": {map[string]any{"no-var": []any{"error", func() {}}}, `@ttsc/lint: rule "no-var": encode options: `},
  } {
    if rules, options, err := ParseRulesWithOptions(malformed.rules); rules != nil || options != nil || err == nil || !strings.HasPrefix(err.Error(), malformed.want) {
      t.Errorf("%s was parsed as %v and %v (%v)", name, rules, options, err)
    }
  }
}
