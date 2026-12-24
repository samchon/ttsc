package linthost

import (
  "strings"
  "testing"
)

// TestFormatBlockRejectsInvalidValues verifies the error of every malformed
// field of the `format` block.
//
// A configuration may come from JSON or untyped JavaScript, so no compiler has
// checked it. The error names the field, and the allowed values where there is
// a fixed set.
//
//  1. Give each field a value of the wrong type, an unknown value or an
//     unknown key.
//  2. Load the configuration.
//  3. Require an error that holds each expected text.
//
// @evidence contracts/testing.md#behavioral-verification Every case loads a whole configuration through the same entry the command uses and reads the error a user sees.
// @evidence contracts/testing.md#independent-expectations Fields and allowed values are written by hand from the documented options.
// @evidence contracts/testing.md#distinguishing-cases Nested fields must be named by their full path, and a wrong value is told apart from a wrong type.
// @evidence contracts/testing.md#execution-ownership The cases decode maps in this process.
func TestFormatBlockRejectsInvalidValues(t *testing.T) {
  sortImports := func(key string, value any) map[string]any {
    return map[string]any{"sortImports": map[string]any{key: value}}
  }
  sortExports := func(key string, value any) map[string]any {
    return map[string]any{"sortExports": map[string]any{key: value}}
  }
  jsDoc := func(key string, value any) map[string]any {
    return map[string]any{"jsDoc": map[string]any{key: value}}
  }
  for _, c := range []struct {
    name   string
    format map[string]any
    want   []string
  }{
    {"unknown key", map[string]any{"printwidth": 80}, []string{"printwidth", "ITtscLintFormat"}},
    {"severity", map[string]any{"severity": "maybe"}, []string{"format.severity"}},
    {"semi", map[string]any{"semi": "yes"}, []string{"format.semi"}},
    {"singleQuote", map[string]any{"singleQuote": 1}, []string{"format.singleQuote"}},
    {"arrowParens type", map[string]any{"arrowParens": true}, []string{"format.arrowParens must be a string"}},
    {"arrowParens value", map[string]any{"arrowParens": "never"}, []string{"arrowParens", "never", `"always" or "avoid"`}},
    {"bracketSpacing", map[string]any{"bracketSpacing": "yes"}, []string{"format.bracketSpacing"}},
    {"quoteProps type", map[string]any{"quoteProps": true}, []string{"format.quoteProps must be a string"}},
    {"quoteProps value", map[string]any{"quoteProps": "always"}, []string{"quoteProps", "always", `"as-needed", "consistent", or "preserve"`}},
    {"useTabs", map[string]any{"useTabs": 0}, []string{"format.useTabs"}},
    {"printWidth", map[string]any{"printWidth": "wide"}, []string{"format.printWidth"}},
    {"printWidth zero", map[string]any{"printWidth": 0}, []string{"format.printWidth must be a positive integer"}},
    {"tabWidth", map[string]any{"tabWidth": 2.5}, []string{"format.tabWidth"}},
    {"tabWidth zero", map[string]any{"tabWidth": 0}, []string{"format.tabWidth must be a positive integer"}},
    {"endOfLine type", map[string]any{"endOfLine": false}, []string{"format.endOfLine"}},
    {"endOfLine value", map[string]any{"endOfLine": "windows"}, []string{"endOfLine", `"lf" or "crlf"`}},
    {"trailingComma type", map[string]any{"trailingComma": true}, []string{"format.trailingComma"}},
    {"trailingComma value", map[string]any{"trailingComma": "always"}, []string{"trailingComma", "always", `"all", "es5", or "none"`}},

    {"sortImports", map[string]any{"sortImports": 123}, []string{"boolean or object"}},
    {"sortImports unknown key", sortImports("bogus", true), []string{"bogus", "order"}},
    {"sortImports order type", sortImports("order", "auto"), []string{"format.sortImports.order"}},
    {"sortImports empty order", sortImports("order", []any{}), []string{"format.sortImports.order", "omit"}},
    {"sortImports caseSensitive", sortImports("caseSensitive", "yes"), []string{"format.sortImports.caseSensitive"}},
    {"sortImports combineTypeAndValue", sortImports("combineTypeAndValue", 1), []string{"format.sortImports.combineTypeAndValue"}},
    {"sortImports unsafeSortRuntimeImports", sortImports("unsafeSortRuntimeImports", "yes"), []string{"format.sortImports.unsafeSortRuntimeImports"}},

    {"sortExports", map[string]any{"sortExports": 3}, []string{"format.sortExports", "boolean or object"}},
    {"sortExports unknown key", sortExports("bogus", true), []string{"format.sortExports", "bogus", "order"}},
    {"sortExports order type", sortExports("order", []any{false}), []string{"format.sortExports.order[0]"}},
    {"sortExports empty order", sortExports("order", []any{}), []string{"format.sortExports.order", "omit"}},
    {"sortExports caseSensitive", sortExports("caseSensitive", "true"), []string{"format.sortExports.caseSensitive"}},
    {"sortExports exportedFirst", sortExports("exportedFirst", 1), []string{"format.sortExports.exportedFirst"}},

    {"jsDoc", map[string]any{"jsDoc": "enabled"}, []string{"format.jsDoc", "boolean or object"}},
    {"jsDoc unknown key", jsDoc("minify", true), []string{"minify"}},
    {"jsDoc sortTags", jsDoc("sortTags", "yes"), []string{"format.jsDoc.sortTags"}},
    {"jsDoc tagSynonyms", jsDoc("tagSynonyms", true), []string{"format.jsDoc.tagSynonyms"}},
    {"jsDoc tagSynonyms value", jsDoc("tagSynonyms", map[string]any{"foo": 42}), []string{`format.jsDoc.tagSynonyms["foo"]`}},
  } {
    _, err := parseExternalConfigStore(map[string]any{"format": c.format}, "")
    if err == nil {
      t.Errorf("%s: want an error", c.name)
      continue
    }
    for _, want := range c.want {
      if !strings.Contains(err.Error(), want) {
        t.Errorf("%s: want %q in the error, got %v", c.name, want, err)
      }
    }
  }
}
