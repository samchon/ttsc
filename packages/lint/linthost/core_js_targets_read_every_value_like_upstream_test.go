package linthost

import (
  "slices"
  "testing"
)

// TestCoreJSTargetsReadEveryValueLikeUpstream verifies the engines and versions
// that core-js-compat reads from each shape of a targets value, and the version
// arithmetic and word splitting behind its tables.
//
//  1. Parse one targets value per row and require its entries or an error.
//  2. Ask for the unavailable features of versions without a number and of one
//     beyond an integer.
//  3. Spell names in camel case, and look up imports that only look like one of
//     ECMAScript.
//
// @evidence contracts/testing.md#behavioral-verification The parser, the feature set and the lookup answer for authored values.
// @evidence contracts/testing.md#independent-expectations core-js-compat 3.49 converts a version by String() and reads the first digits in it, ECMAScript defines that conversion, and change-case documents `version_1_2_10`.
// @evidence contracts/testing.md#distinguishing-cases Each kind of JSON value stands as a version, as the browsers and as the whole. A module version stands above and below the asked one, and beside an engine without modules.
// @evidence contracts/testing.md#execution-ownership Values are authored in memory, and an empty temporary directory holds no configuration.
func TestCoreJSTargetsReadEveryValueLikeUpstream(t *testing.T) {
  opts := browserslistOpts{files: newBrowserslistFiles(ruleInputs{}, t.TempDir())}
  parse := func(text string) ([]string, error) {
    t.Helper()
    value, err := browserslistParseOrderedJSON([]byte(text))
    if err != nil {
      t.Fatal(err)
    }
    entries, err := polyfillParseTargets(value, opts)
    var got []string
    for _, entry := range entries {
      got = append(got, entry.engine+" "+entry.version)
    }
    return got, err
  }
  for _, row := range []struct {
    text string
    want []string
  }{
    {`{"chrome":true,"edge":false,"ie":null,"opera":{}}`, []string{"chrome true", "edge false", "ie null", "opera [object Object]"}},
    {`{"chrome":["80"],"edge":[80,[90,null]]}`, []string{"chrome 80", "edge 80,90,"}},
    {`{"chrome":1234567.5,"edge":1e21,"ie":0.5,"opera":0.0625}`, []string{"chrome 1234567.5", "edge 1e+21", "ie 0.5", "opera 0.0625"}},
    {`{"chrome":1e-7,"edge":-1.5e-10,"ie":0.000001,"opera":-0}`, []string{"chrome 1e-7", "edge -1.5e-10", "ie 0.000001", "opera 0"}},
    {`{"chrome":1e400,"edge":-1e400}`, []string{"chrome Infinity", "edge -Infinity"}},
    {`{"firefox":"9","fx":"10","unknown":"1"}`, []string{"firefox 9"}},
    {`{"firefox":"10","fx":"9.1"}`, []string{"firefox 9.1"}},
    {`{"browsers":["chrome 80"],"esmodules":false,"node":0}`, []string{"chrome 80"}},
    {`{"browsers":"","node":"6"}`, []string{"node 6"}},
    {`{"esmodules":"intersect","chrome":"80","ie":"11","node":"6"}`, []string{"chrome 80", "node 13.2"}},
    {`false`, nil},
  } {
    if got, err := parse(row.text); err != nil || !slices.Equal(got, row.want) {
      t.Errorf("%s has the targets %q (%v), want %q", row.text, got, err, row.want)
    }
  }
  for _, text := range []string{
    `5`, `[5]`, `["chrome 80",null]`, `{"browsers":true}`, `{"browsers":["chrome 80",5]}`, `{"browsers":["unknown 1"]}`,
    `{"node":"current"}`, `{"firefox":"TP","fx":"9"}`, `{"firefox":"9","fx":"TP"}`, `{"esmodules":"intersect","safari":"TP"}`,
  } {
    if got, err := parse(text); err == nil {
      t.Errorf("%s has the targets %q, want an error", text, got)
    }
  }

  unavailable := func(text string) map[string]struct{} {
    t.Helper()
    value, err := browserslistParseOrderedJSON([]byte(text))
    if err != nil {
      t.Fatal(err)
    }
    return polyfillUnavailableFeatureSet(value, opts)
  }
  for _, text := range []string{`"safari TP"`, `{"safari":"next"}`, `{"node":"current"}`} {
    if got := unavailable(text); got != nil {
      t.Errorf("%s has %d unavailable features, want no answer", text, len(got))
    }
  }
  // Array#toSorted came with Node.js 20.
  for text, want := range map[string]bool{`{"node":"19.9"}`: true, `{"node":"20"}`: false, `{"node":"99999999999999999999"}`: false} {
    set := unavailable(text)
    if _, missing := set["es.array.to-sorted"]; set == nil || missing != want {
      t.Errorf("%s lacks Array#toSorted = %t (answered = %t), want %t", text, missing, set != nil, want)
    }
  }

  for name, want := range map[string]string{
    "test string": "testString", "TestV2": "testV2", "_foo_bar_": "fooBar", "XMLHttpRequest": "xmlHttpRequest",
    "version 1.2.10": "version_1_2_10", "": "", "--": "",
  } {
    if got := polyfillCamelCase(name); got != want {
      t.Errorf("%q is %q in camel case, want %q", name, got, want)
    }
  }
  for name, want := range map[string]bool{
    "es-array-at": true, "es6.promise": true, "es.prototype.array": true, "es-unheard-of": false, "es": false, "polyfill-": false, "$": false,
  } {
    if got := polyfillGetCandidates(name) != nil; got != want {
      t.Errorf("%s can name a polyfill = %t, want %t", name, got, want)
    }
  }
}
