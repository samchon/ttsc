package linthost

import (
  "bytes"
  "cmp"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "sort"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFormatPrettierConformance verifies that the formatter brings the sources
// of the shared corpus to the text Prettier 3.8.3 gives them, or keeps them where
// the corpus names a difference.
//
// `test_prettier_gives_every_text_of_the_format_corpus` of `tests/test-lint`
// gives the same file to the real Prettier, so an expectation cannot drift from
// it. Rules that Prettier has no option for (`jsDoc`, `sortImports` and
// `sortExports`) hold sources that both leave as they are.
//
//  1. Match the cases that name a rule against the registered format rules and the
//     node kinds each of them visits.
//  2. Run such a case under its rule alone, with the options that
//     expandFormatBlock gives it, so that no other rule hides a difference.
//  3. Run every other case under its whole `format` block, twice.
//
// @evidence contracts/testing.md#behavioral-verification Each case runs its owning rule or the whole format configuration under resolved public options and compares the whole text. A rule or a visited node kind without a case fails. Node-kind presence does not itself prove a rule callback ran for each kind.
// @evidence contracts/testing.md#independent-expectations The expectations are Prettier's own output: the texts it published in its test snapshots, named by `origin`, and those that the TypeScript unit requires from the installed Prettier.
// @evidence contracts/testing.md#distinguishing-cases The authored cases cover semicolon/member boundaries, ASI guards, width constructs, patterns, import attributes, import effects and CRLF, with twins at the last fitting width and one below it. Every rule with a Prettier option needs a case that changes. Dedicated tests verify the ordering and JSDoc transformations.
// @evidence contracts/testing.md#execution-ownership The test reads one checked-in JSON file. Sources are parsed and edited in memory, and neither Node nor Prettier takes part.
func TestFormatPrettierConformance(t *testing.T) {
  corpus, err := os.ReadFile(filepath.Join("..", "test", "testdata", "prettier-conformance.json"))
  if err != nil {
    t.Fatal(err)
  }
  decoder := json.NewDecoder(bytes.NewReader(corpus))
  decoder.DisallowUnknownFields()
  var cases []prettierConformanceCase
  if err := decoder.Decode(&cases); err != nil {
    t.Fatal(err)
  }
  var ofRules []prettierConformanceCase
  for _, c := range cases {
    if c.Rule != "" {
      ofRules = append(ofRules, c)
    }
  }
  if len(ofRules) == 0 || len(ofRules) == len(cases) {
    t.Fatalf("%d of %d cases name a rule", len(ofRules), len(cases))
  }
  assertPrettierConformanceCorpusCoversFormatRules(t, ofRules)
  for _, c := range cases {
    format := c.Format
    if format == nil {
      format = map[string]any{}
    }
    if c.Rule == "" {
      assertFormatCases(t, format, []formatCase{{name: c.Name, ext: c.Ext, src: c.Source, want: c.Expected}})
      continue
    }
    expanded, err := expandFormatBlock(format)
    if err != nil {
      t.Errorf("%s/%s: %v", c.Rule, c.Name, err)
      continue
    }
    entry, ok := expanded[c.Rule].([]any)
    if !ok || len(entry) != 2 {
      t.Errorf("%s/%s: the format block does not enable the rule: %#v", c.Rule, c.Name, expanded[c.Rule])
      continue
    }
    options, err := json.Marshal(entry[1])
    if err != nil {
      t.Errorf("%s/%s: %v", c.Rule, c.Name, err)
      continue
    }
    assertFormatRuleCases(t, c.Rule, []formatRuleCase{{
      name:    c.Rule + "/" + c.Name,
      ext:     c.Ext,
      options: string(options),
      src:     c.Source,
      want:    c.Expected,
    }})
  }
}

// prettierConformanceCase is one entry of the shared corpus.
type prettierConformanceCase struct {
  // Rule is the only rule that runs. Without it the whole `format` block does.
  Rule string `json:"rule"`
  Name string `json:"name"`
  // Ext is the source extension, ".ts" when empty.
  Ext string `json:"ext"`
  // Origin is the test of Prettier whose published output Expected repeats.
  Origin string         `json:"origin"`
  Format map[string]any `json:"format"`
  Source string         `json:"source"`
  // Expected is the formatted text, empty when the source stays as it is.
  Expected string `json:"expected"`
  // Difference says why Prettier gives another text than ttsc.
  Difference string `json:"difference"`
}

func assertPrettierConformanceCorpusCoversFormatRules(t *testing.T, cases []prettierConformanceCase) {
  t.Helper()
  covered := make(map[string]struct{}, len(cases))
  witnessed := make(map[string]bool, len(cases))
  visitCoverage := make(map[string]map[shimast.Kind]struct{}, len(cases))
  namedCases := make(map[string]struct{}, len(cases))
  for _, testCase := range cases {
    if testCase.Rule == "" || testCase.Name == "" {
      t.Errorf("Prettier conformance cases require both rule and name: %+v", testCase)
      continue
    }
    key := testCase.Rule + "/" + testCase.Name
    if _, exists := namedCases[key]; exists {
      t.Errorf("duplicate Prettier conformance case %q", key)
    }
    namedCases[key] = struct{}{}
    covered[testCase.Rule] = struct{}{}
    if testCase.Expected != "" {
      witnessed[testCase.Rule] = true
    }
    kinds := visitCoverage[testCase.Rule]
    if kinds == nil {
      kinds = make(map[shimast.Kind]struct{})
      visitCoverage[testCase.Rule] = kinds
    }
    for kind := range sourceNodeKinds(t, testCase) {
      kinds[kind] = struct{}{}
    }
  }
  var registeredNames []string
  for _, name := range AllRuleNames() {
    rule := LookupRule(name)
    if rule != nil && strings.HasPrefix(name, "format/") && isFormatRule(rule) {
      registeredNames = append(registeredNames, name)
    }
  }
  sort.Strings(registeredNames)
  var missing, missingWitness, missingVisits, unknown []string
  for _, name := range registeredNames {
    if _, exists := covered[name]; !exists {
      missing = append(missing, name)
      continue
    }
    if !witnessed[name] && !formatRuleHasNoPrettierOracle(name) {
      missingWitness = append(missingWitness, name)
    }
    for _, kind := range LookupRule(name).Visits() {
      if _, found := visitCoverage[name][kind]; !found {
        missingVisits = append(missingVisits, fmt.Sprintf("%s:%d", name, kind))
      }
    }
  }
  for name := range covered {
    if rule := LookupRule(name); rule == nil || !strings.HasPrefix(name, "format/") || !isFormatRule(rule) {
      unknown = append(unknown, name)
    }
  }
  sort.Strings(unknown)
  if len(missing) > 0 || len(missingWitness) > 0 || len(missingVisits) > 0 || len(unknown) > 0 {
    t.Errorf("Prettier conformance corpus mismatch: missing=%v missingWitness=%v missingVisits=%v unknown=%v", missing, missingWitness, missingVisits, unknown)
  }
}

func formatRuleHasNoPrettierOracle(name string) bool {
  switch name {
  case "format/jsdoc", "format/sort-imports", "format/sort-exports":
    return true
  default:
    return false
  }
}

// sourceNodeKinds walks the source of a case, parsed as its extension says, and
// returns every node kind it actually contains. The registry check above makes a
// new `Visits()` kind a test failure until a real case contains that syntax.
func sourceNodeKinds(t *testing.T, c prettierConformanceCase) map[shimast.Kind]struct{} {
  t.Helper()
  kinds := make(map[shimast.Kind]struct{})
  var walk func(*shimast.Node)
  walk = func(node *shimast.Node) {
    if node == nil {
      return
    }
    kinds[node.Kind] = struct{}{}
    node.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(parseSourceText(t, "/src/main"+cmp.Or(c.Ext, ".ts"), c.Source).AsNode())
  return kinds
}
