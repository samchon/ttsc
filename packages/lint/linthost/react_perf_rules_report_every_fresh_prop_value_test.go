package linthost

import (
  "encoding/json"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestReactPerfRulesReportEveryFreshPropValue verifies that each react-perf rule
// reports every value a prop may receive that is created on the spot, and no
// other.
//
// The rules once stopped at the first fresh value, passed over `&&` and
// `bind`, and took any function named `Array` for the built-in one.
//
//  1. Run each rule on props whose branches create values and on stable twins.
//  2. Require the exact text of every finding, in order.
//  3. Repeat with prop names in the allow list, on native and other elements.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations The source of eslint-plugin-react-perf and the evaluation of JavaScript operators decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every silent form stands beside the nearest form that must be reported.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestReactPerfRulesReportEveryFreshPropValue(t *testing.T) {
  for _, row := range []struct {
    rule, options, source string
    want                  []string
  }{
    {"jsx-no-new-function-as-prop", "", "<A b={c.bind(d)} e={this.f['bind'](g)} h={i?.bind(j)} k={(l.bind)(m)} />;",
      []string{"c.bind(d)", "this.f['bind'](g)", "i?.bind(j)", "(l.bind)(m)"}},
    {"jsx-no-new-function-as-prop", "", "<A b={c.bind} d={bind(e)} f={g.bound(h)} i={j.bind(k).l} m={new n.bind(o)} />;", nil},
    {"jsx-no-new-function-as-prop", "", "<A b={c && (() => 1)} d={(() => 2) && e} />;", []string{"() => 1"}},

    {"jsx-no-new-array-as-prop", "", "<A b={c ? [1] : [2]} d={e || [3]} f={g ?? [4]} h={i ? j && [5] : k || [6]} />;", []string{"[1]", "[2]", "[3]", "[4]", "[5]", "[6]"}},
    {"jsx-no-new-array-as-prop", "", "<A b={[1] ? c : d} e={[2] === f} g={h([3])} i={[4].length} j={[5] + k} />;", nil},
    {"jsx-no-new-array-as-prop", "", "<A b={([1] as const)!} c={[2] satisfies D} />;", []string{"[1]", "[2]"}},
    {"jsx-no-new-array-as-prop", "", "import { Array } from 'a'; <A b={Array(1)} c={new Array(2)} />;", nil},
    {"jsx-no-new-array-as-prop", "", "<A b={(Array)(1)} c={new Array} d={a.Array(2)} />;", []string{"(Array)(1)", "new Array"}},

    {"jsx-no-new-object-as-prop", "", "function f(Object) { return <A b={Object()} />; } <A b={Object()} c={new Object()} d={new Map()} />;", []string{"Object()", "new Object()"}},
    {"jsx-no-jsx-as-prop", "", "<A b={c && <D />} e={f ? <></> : <G></G>} h=\"i\" j k={() => <L />}><M /></A>;", []string{"<D />", "<></>", "<G></G>"}},

    {"jsx-no-new-object-as-prop", `{"nativeAllowList":["STYLE","itemprop"]}`, "<div style={{}} itemProp={{}} data-a={{ b: 1 }} />; <A style={{ c: 1 }} />; <a.b style={{ d: 1 }} />;",
      []string{"{ b: 1 }", "{ c: 1 }", "{ d: 1 }"}},
  } {
    engine, err := newRuleSnapshotEngine("react-perf/"+row.rule, json.RawMessage(row.options))
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, "/virtual/test.tsx", row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s %s on %q reports %q, want %q", row.rule, row.options, row.source, got, row.want)
    }
  }
}
