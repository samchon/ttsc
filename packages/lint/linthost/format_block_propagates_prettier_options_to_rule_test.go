package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestFormatBlockPropagatesPrettierOptionsToRule verifies the rules, severities and
// options that the `format` block produces.
//
// The block is the only owner of format rules. They stay out of `ttsc check`
// unless `severity` asks for them, but keep their options for `ttsc format`.
//
//  1. Load configurations without a block, with an empty one, with a severity
//     and with a `format/*` entry in `rules`.
//  2. Require the enabled rules of each.
//  3. Load blocks that set options, one alone and many together.
//  4. Require the exact fields each rule receives, and no payload for a rule
//     that is switched off. A `format/*` entry in `rules` is dropped without a
//     warning.
//
// @evidence contracts/testing.md#behavioral-verification Every case loads a whole configuration through the entry the command uses and reads the rules and options it hands to the engine.
// @evidence contracts/testing.md#independent-expectations Option names and values are written by hand from Prettier's option names and each rule's documented options.
// @evidence contracts/testing.md#distinguishing-cases The sorting rules are off by default and the documentation rule is on, and each is switched the other way. An ordinary rule stays enabled beside a missing block.
// @evidence contracts/testing.md#execution-ownership The cases decode maps in this process.
func TestFormatBlockPropagatesPrettierOptionsToRule(t *testing.T) {
  load := func(config map[string]any) RuleResolver {
    t.Helper()
    resolver, err := parseExternalConfigStore(config, "")
    if err != nil {
      t.Fatalf("%v: %v", config, err)
    }
    return resolver
  }

  // Severities.
  enabled := load(map[string]any{"rules": map[string]any{"no-var": "error"}}).EnabledRuleConfig()
  if enabled["no-var"] != SeverityError {
    t.Errorf("an ordinary rule stays enabled without a format block: %v", enabled)
  }
  for name := range enabled {
    if isRegisteredFormatRule(name) {
      t.Errorf("%s is enabled without a format block", name)
    }
  }
  byDefault := []string{"format/semi", "format/quotes", "format/trailing-comma", "format/print-width", "format/jsdoc"}
  for severity, want := range map[string]Severity{"": SeverityOff, "warning": SeverityWarn} {
    format := map[string]any{}
    if severity != "" {
      format["severity"] = severity
    }
    resolver := load(map[string]any{"format": format})
    enabled := resolver.EnabledRuleConfig()
    for _, name := range byDefault {
      if got, found := enabled[name]; got != want || found != (want != SeverityOff) {
        t.Errorf("severity %q: %s is %v", severity, name, got)
      }
      if name != "format/jsdoc" && len(resolver.RuleOptions(name)) == 0 {
        t.Errorf("severity %q: %s has no options for the format command", severity, name)
      }
    }
    if _, found := enabled["format/sort-imports"]; found {
      t.Errorf("severity %q: sorting is on without being asked for", severity)
    }
  }

  // Options. Each expectation lists fields the payload must hold.
  for _, c := range []struct {
    name   string
    config map[string]any
    want   map[string]string
  }{
    {
      name: "every option",
      config: map[string]any{"format": map[string]any{
        "semi": false, "singleQuote": true, "trailingComma": "es5", "bracketSpacing": false,
        "printWidth": 100, "tabWidth": 4, "useTabs": true, "endOfLine": "crlf",
        "sortImports": map[string]any{
          "order": []any{"<TYPES>", "", "^[./]"}, "caseSensitive": true, "combineTypeAndValue": true, "unsafeSortRuntimeImports": true,
        },
        "sortExports": map[string]any{"order": []any{"<TYPES>", "^[.]"}, "caseSensitive": true, "exportedFirst": false},
        "jsDoc":       map[string]any{"tagSynonyms": map[string]any{"foo": "bar"}, "sortTags": true},
      }},
      want: map[string]string{
        "format/semi":                   `{"prefer":"never"}`,
        "format/orphan-semi":            `{"semi":false}`,
        "format/arrow-parens":           `{"prefer":"always","semi":false}`,
        "format/ternary-nullish-parens": `{"semi":false}`,
        "format/quotes":                 `{"prefer":"single"}`,
        "format/trailing-comma":         `{"mode":"es5"}`,
        "format/bracket-spacing":        `{"spacing":false}`,
        "format/print-width":            `{"printWidth":100,"tabWidth":4,"useTabs":true,"endOfLine":"crlf","trailingComma":"es5","bracketSpacing":false}`,
        "format/statement-split":        `{"printWidth":100,"tabWidth":4,"useTabs":true,"endOfLine":"crlf"}`,
        "format/indent":                 `{"tabWidth":4,"useTabs":true,"endOfLine":"crlf"}`,
        "format/whitespace":             `{"endOfLine":"crlf"}`,
        "format/brace-continuation":     `{"endOfLine":"crlf"}`,
        "format/sort-imports":           `{"order":["<TYPES>","","^[./]"],"caseSensitive":true,"combineTypeAndValue":true,"unsafeSortRuntimeImports":true,"endOfLine":"crlf"}`,
        "format/sort-exports":           `{"order":["<TYPES>","^[.]"],"caseSensitive":true,"exportedFirst":false,"endOfLine":"crlf"}`,
        "format/jsdoc":                  `{"tagSynonyms":{"foo":"bar"},"sortTags":true}`,
      },
    },
    {
      name:   "one width",
      config: map[string]any{"format": map[string]any{"printWidth": 120}},
      want:   map[string]string{"format/print-width": `{"printWidth":120}`},
    },
    {
      name:   "one semicolon option",
      config: map[string]any{"format": map[string]any{"semi": false}},
      want:   map[string]string{"format/semi": `{"prefer":"never"}`},
    },
    {
      name: "a format rule among the rules is dropped",
      config: map[string]any{
        "format": map[string]any{"semi": true},
        "rules":  map[string]any{"format/semi": []any{"off", map[string]any{"prefer": "never"}}},
      },
      want: map[string]string{"format/semi": `{"prefer":"always"}`},
    },
  } {
    resolver := load(c.config)
    if unknown := NewEngineWithResolver(resolver).UnknownRules(); len(unknown) != 0 {
      t.Errorf("%s: the commands warn of %q", c.name, unknown)
    }
    for rule, fields := range c.want {
      var want, got map[string]any
      if err := json.Unmarshal([]byte(fields), &want); err != nil {
        t.Fatal(err)
      }
      if err := json.Unmarshal(resolver.RuleOptions(rule), &got); err != nil {
        t.Errorf("%s: %s has no readable options: %v", c.name, rule, err)
        continue
      }
      for field, value := range want {
        wanted, _ := json.Marshal(value)
        if found, _ := json.Marshal(got[field]); string(found) != string(wanted) {
          t.Errorf("%s: %s.%s is %s, want %s", c.name, rule, field, found, wanted)
        }
      }
    }
  }

  // Which rules the block expands to.
  if out, err := expandFormatBlock(nil); err != nil || out == nil || len(out) != 0 {
    t.Errorf("a missing block expands to an empty map: %v, %v", out, err)
  }
  for _, c := range []struct {
    format map[string]any
    rule   string
    want   string
  }{
    {map[string]any{}, "format/jsdoc", `["off",`},
    {map[string]any{"jsDoc": false}, "format/jsdoc", `null`},
    {map[string]any{}, "format/sort-imports", `null`},
    {map[string]any{"sortImports": false}, "format/sort-imports", `null`},
    {map[string]any{"sortImports": true}, "format/sort-imports", `["off",{}]`},
    {map[string]any{}, "format/sort-exports", `null`},
    {map[string]any{"sortExports": false}, "format/sort-exports", `null`},
    {map[string]any{"sortExports": true}, "format/sort-exports", `["off",{}]`},
  } {
    out, err := expandFormatBlock(c.format)
    if err != nil {
      t.Errorf("%v: %v", c.format, err)
      continue
    }
    _, found := out[c.rule]
    entry, _ := json.Marshal(out[c.rule])
    if found != (c.want != `null`) || !strings.HasPrefix(string(entry), c.want) {
      t.Errorf("%v: %s expands to %s, want %s", c.format, c.rule, entry, c.want)
    }
  }
}
