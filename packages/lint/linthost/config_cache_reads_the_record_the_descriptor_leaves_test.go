package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestConfigCacheReadsTheRecordTheDescriptorLeaves verifies the native host
// takes a typed config from the record the descriptor factory stored for it.
//
// Both evaluate the same config in a process of their own. A key or a shape that
// only one side changes would evaluate every edit twice, and no result differs.
//
//  1. Write the record at the path and in the shape the factory stores.
//  2. Load the config, and require the recorded value without an evaluation.
//  3. Damage the record, and move what it proves. Require one evaluation each.
//
// @evidence contracts/testing.md#behavioral-verification The production cache loader answers from the authored file, or asks the supplied evaluation, which counts its calls.
// @evidence contracts/testing.md#independent-expectations The path and the JSON text are spelled out here. test_lint_descriptor_decides_from_supplied_evaluations requires the same key and shape of the factory, so neither side can move alone.
// @evidence contracts/testing.md#distinguishing-cases A complete record contrasts with a truncated one, one without a proof, one of another version, one whose helper was edited and one that another environment answered.
// @evidence contracts/testing.md#execution-ownership The evaluation is a supplied function, so no process starts. The projects and the folder of the records are temporary.
func TestConfigCacheReadsTheRecordTheDescriptorLeaves(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  digest := func(text string) string {
    sum := sha256.Sum256([]byte(text))
    return hex.EncodeToString(sum[:])
  }
  const text, helperText = "export default authored;\n", "// helper\n"
  const asked = "LINT_CASE_DESCRIPTOR_RECORD"
  t.Setenv(asked, "one")
  answer := digest(asked + "\x00=one\x00")
  environment := `{"reads":["` + asked + `"],"digest":"` + answer + `"}`
  cases := []struct {
    name    string
    version string
    edit    func(record string) string
    helper  string
    want    int
  }{
    {name: "complete"},
    {name: "truncated", edit: func(record string) string { return record[:len(record)-1] }, want: 1},
    {name: "unproven", edit: func(record string) string {
      return `{"value":{"rules":{"no-var":"error"}},"dependencies":[],"dependenciesTracked":true,"environment":` + environment + `}`
    }, want: 1},
    {name: "without an environment", edit: func(record string) string {
      return strings.Replace(record, `"environment":`, `"other":`, 1)
    }, want: 1},
    {name: "of another answer", edit: func(record string) string {
      return strings.Replace(record, answer, digest(""), 1)
    }, want: 1},
    {name: "without an answer", edit: func(record string) string {
      return strings.Replace(record, answer, "", 1)
    }, want: 1},
    {name: "not marked as complete", edit: func(record string) string {
      return strings.Replace(record, `"dependenciesTracked":true`, `"dependenciesTracked":false`, 1)
    }, want: 1},
    {name: "no config", edit: func(record string) string {
      return strings.Replace(record, `{"rules":{"no-var":"error"}}`, `["error"]`, 1)
    }, want: 1},
    {name: "a number no host reads", edit: func(record string) string {
      return strings.Replace(record, `"no-var":"error"`, `"no-var":1e999`, 1)
    }, want: 1},
    {name: "another version", version: "v0", want: 1},
    {name: "an edited helper", helper: "// edited\n", want: 1},
  }
  temporary := t.TempDir()
  directory := filepath.Join(temporary, "ttsc-lint-config-cache")
  if err := os.MkdirAll(directory, 0o755); err != nil {
    t.Fatal(err)
  }
  for _, scenario := range cases {
    project := realProjectPath(t.TempDir())
    config, helper := filepath.Join(project, "lint.config.ts"), filepath.Join(project, "helper.ts")
    writeFile(t, config, text)
    writeFile(t, helper, helperText)
    literal := func(value string) string {
      body, err := json.Marshal(value)
      if err != nil {
        t.Fatal(err)
      }
      return string(body)
    }
    var proofs []string
    for location, body := range map[string]string{config: text, helper: helperText} {
      proofs = append(proofs, `{"digest":"`+digest(body)+`","identityStable":true,"kind":"file","path":`+
        literal(location)+`,"realpath":`+literal(location)+`,"scope":"watch"}`)
    }
    record := `{"value":{"rules":{"no-var":"error"}},"dependencies":[` + strings.Join(proofs, ",") + `],"dependenciesTracked":true,"environment":` + environment + `}`
    if scenario.edit != nil {
      record = scenario.edit(record)
    }
    version := scenario.version
    if version == "" {
      version = "v16"
    }
    stored := filepath.Join(directory, digest(strings.Join([]string{version, "config-graph", config, text}, "\x00"))+".json")
    writeFile(t, stored, record)
    if scenario.helper != "" {
      writeFile(t, helper, scenario.helper)
    }

    evaluations := 0
    evaluated, err := loadCachedConfigEvaluation(&configProofs{kept: configEvaluationsIn(temporary)}, config, func(string) (evaluatedConfigFile, error) {
      evaluations++
      return evaluatedConfigFile{
        value: map[string]any{"rules": map[string]any{"no-var": "off"}},
        dependencyDigests: []configDependencyFingerprint{{
          Path:           config,
          Digest:         digest(text),
          IdentityStable: true,
          Kind:           configDependencyFile,
          Realpath:       &config,
          Scope:          configDependencyWatch,
        }},
      }, nil
    })
    if err != nil {
      t.Fatalf("%s: %v", scenario.name, err)
    }
    value, _ := evaluated.value.(map[string]any)
    rules, _ := value["rules"].(map[string]any)
    severity := "error"
    if scenario.want != 0 {
      severity = "off"
    }
    if evaluations != scenario.want || rules["no-var"] != severity {
      t.Errorf("%s: %d evaluations and no-var %v, want %d and %s", scenario.name, evaluations, rules["no-var"], scenario.want, severity)
    }
  }
}
