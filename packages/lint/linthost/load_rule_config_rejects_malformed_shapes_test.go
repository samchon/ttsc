package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestLoadRuleConfigRejectsMalformedShapes verifies that a config of another
// shape is an error at the key that is wrong.
//
// A misspelled key, an empty pattern or an empty base read as "nothing was
// asked" would drop the rules an author wrote without a word.
//
//  1. Load one discovered lint.config.json for each malformed key, its value and
//     its items, and one whose base is malformed. Require the message that names
//     the key.
//  2. Load the accepted neighbor of each.
//  3. Give the plugin entry every malformed configFile, and a good one.
//
// @evidence contracts/testing.md#behavioral-verification LoadConfigResolver discovers, reads and parses each authored file, and its error names the key.
// @evidence contracts/testing.md#independent-expectations ITtscLintConfig documents the six keys, a string or string array for files and ignores, and a path for extends and configFile.
// @evidence contracts/testing.md#distinguishing-cases A wrong type, an empty string, a blank one, a wrong container and a wrong item are separate, as are files and ignores, a root and its base, and null against an empty value.
// @evidence contracts/testing.md#execution-ownership Runs in the test process over a temporary project; a JSON config starts no evaluator.
func TestLoadRuleConfigRejectsMalformedShapes(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), "{}")
  config := filepath.Join(root, "lint.config.json")
  writeFile(t, filepath.Join(root, "good.json"), `{"rules":{"no-var":"error"}}`)
  writeFile(t, filepath.Join(root, "bad.json"), `{"rule":{"no-var":"error"}}`)
  for _, row := range []struct {
    config string
    // want is a part of the error, or empty for an accepted config.
    want string
  }{
    {`{}`, ""},
    {`{"extends":null,"files":null,"ignores":null,"plugins":null}`, ""},
    {`{"extends":"./good.json"}`, ""},
    {`{"files":"src/**","ignores":"dist/**","rules":{}}`, ""},
    {`{"files":["src/**"],"ignores":["dist/**","lib/**"],"format":{}}`, ""},
    {`{"extends":""}`, `config.extends must not be empty`},
    {`{"extends":" "}`, `config.extends must not be empty`},
    {`{"extends":7}`, `config.extends must be a string path to another config file`},
    {`{"extends":["./good.json"]}`, `config.extends must be a string path to another config file`},
    {`{"extends":"./bad.json"}`, `config.extends has unknown key "rule"`},
    {`{"rule":{}}`, `config has unknown key "rule"`},
    {`{"ignore":["dist/**"]}`, `config has unknown key "ignore"`},
    {`{"Rules":{}}`, `config has unknown key "Rules"`},
    {`{"files":""}`, `config.files must not contain an empty pattern`},
    {`{"files":["src/**"," "]}`, `config.files[1] must not be empty`},
    {`{"files":["src/**",7]}`, `config.files[1] must be a string`},
    {`{"files":{"src":true}}`, `config.files must be a string or string array`},
    {`{"ignores":" "}`, `config.ignores must not contain an empty pattern`},
    {`{"ignores":[""]}`, `config.ignores[0] must not be empty`},
    {`{"ignores":[null]}`, `config.ignores[0] must be a string`},
    {`{"ignores":7}`, `config.ignores must be a string or string array`},
    {`{"plugins":["./rules"]}`, `config.plugins must be an object of contributors by namespace`},
    {`{"plugins":"./rules"}`, `config.plugins must be an object of contributors by namespace`},
    {`{"rules":["no-var"]}`, `config.rules must be a rule severity map`},
    {`{"format":true}`, `config.format must be an object`},
    {`{"rules":{"no-var":"error","eslint/no-var":"error"}}`, `config.rules: @ttsc/lint: rule keys "eslint/no-var" and "no-var" both resolve to "no-var"`},
    {`{"rules":{"no-var":"fatal"}}`, `rule "no-var": unknown severity "fatal"`},
    {`{"rules":{"no-var":[3]}}`, `rule "no-var": unknown severity 3`},
    {`{"rules":{"no-var":[]}}`, `rule "no-var": severity tuple must not be empty`},
    {`{"rules":{"no-var":true}}`, `rule "no-var": severity must be one of`},
    {`[]`, `must export an ITtscLintConfig object`},
  } {
    writeFile(t, config, row.config)
    _, err := LoadConfigResolver(&PluginEntry{}, root, "tsconfig.json")
    assertConfigShapeError(t, row.config, row.want, err)
  }

  writeFile(t, config, `{"rule":{}}`)
  for _, row := range []struct {
    value any
    want  string
  }{
    {"good.json", ""},
    {filepath.Join(root, "good.json"), ""},
    {"", `"configFile" must not be empty`},
    {" ", `"configFile" must not be empty`},
    {float64(7), `"configFile" must be a string path`},
    {nil, `"configFile" must be a string path`},
    {[]any{"good.json"}, `"configFile" must be a string path`},
  } {
    _, err := LoadConfigResolver(
      &PluginEntry{Config: map[string]any{"configFile": row.value}},
      root,
      "tsconfig.json",
    )
    assertConfigShapeError(t, row.value, row.want, err)
  }
}

func assertConfigShapeError(t *testing.T, input any, want string, err error) {
  t.Helper()
  if want == "" {
    if err != nil {
      t.Errorf("%v was refused: %v", input, err)
    }
    return
  }
  if err == nil || !strings.Contains(err.Error(), want) {
    t.Errorf("%v ended with %v, want %q", input, err, want)
  }
}
