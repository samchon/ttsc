package linthost

import "testing"

// TestUnicornPreferSpreadAgreesWithUpstream verifies that `unicorn/prefer-spread`
// reads the five calls that a spread replaces, and moves the arguments of
// `concat` whose kind the source shows.
//
// The rule once read `Array.from` alone, without a fix. `concat`, `slice`,
// `toSpliced` and `split("")` passed.
//
//  1. Rewrite each call, with its commas, holes, parentheses and semicolon.
//  2. Withhold the rewrite where a comment or a type argument would be lost.
//  3. Offer each reading of an unknown argument, and of a text with an unknown
//     or a two-unit character.
//  4. Pass the other calls, receivers and arguments.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its findings, fixed texts and suggested texts are compared.
// @evidence contracts/testing.md#independent-expectations The test file of eslint-plugin-unicorn 64.0.0 decides the rows, and each rewritten array holds the elements that `concat` returns by ECMAScript.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in one comma, comment, parenthesis, argument or name that decides the rewrite.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornPreferSpreadAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/prefer-spread"
  for _, row := range [][2]string{
    {"const a = Array.from(b);", "const a = [...b];"},
    {"const a = []\nArray.from(b).forEach(c);", "const a = []\n;[...b].forEach(c);"},
    {"const a = [];\nArray.from(b).forEach(c);", "const a = [];\n[...b].forEach(c);"},
    {"function a() {}\nArray.from(b).forEach(c);", "function a() {}\n[...b].forEach(c);"},
    {"if (a) Array.from(b).forEach(c);", "if (a) [...b].forEach(c);"},
    {"a = ((Array).from)((0, b));", "a = [...(0, b)];"},
    {"a = Array.from([...b, ...c], );", "a = [...b, ...c];"},
    {"a = Array.from((/* d */ b));", "a = [...(/* d */ b)];"},
    // The receiver of `concat` is a literal.
    {"a = [1].concat(2);", "a = [1, 2];"},
    {"a = [1].concat([2, 3]);", "a = [1, 2, 3];"},
    {"a = [1,].concat(2);", "a = [1, 2,];"},
    {"a = [1,].concat([2, 3],);", "a = [1, 2, 3,];"},
    {"a = (( (( (( [1,] )).concat ))( (([2, 3])) ,) ));", "a = (( (( (( [1, 2, 3,] )) )) ));"},
    {"a = (( (( (( [1,] )).concat ))( (([2, 3])) , b ) ));", "a = (( (( (( [1, 2, 3,] )).concat ))( b ) ));"},
    {"a = [].concat([,], []);", "a = [,];"},
    {"a = [,].concat([,,], [,]);", "a = [, ,, ,];"},
    {"a = [1].concat([2,,], [3,,]);", "a = [1, 2,, 3,,];"},
    {"a = [1,].concat([2,], [3,]);", "a = [1, 2, 3,];"},
    {"a = [1].concat([/* b */ 2]);", "a = [1, /* b */ 2];"},
    {"a = [].concat(undefined, null, '', false, 0, 1n, -b, typeof b, /b/, {});", "a = [undefined, null, '', false, 0, 1n, -b, typeof b, /b/, {}];"},
    // It is another expression.
    {"b()\na.concat(2);", "b()\n;[...a, 2];"},
    {"a = b.concat();", "a = [...b];"},
    {"a = b.concat([]);", "a = [...b];"},
    {"a = b.concat([2, 3], c);", "a = [...b, 2, 3].concat(c);"},
    {"a = b.concat((0, 1));", "a = [...b, (0, 1)];"},
    {"a = (await b).concat(1);", "a = [...(await b), 1];"},
    {"const c = 2 + 3; a = b.concat(c, c === d, 'e' + d);", "const c = 2 + 3; a = [...b, c, c === d, 'e' + d];"},
    {"const c = [2 + 3] as const; a = b.concat(c, d ? c : [1]);", "const c = [2 + 3] as const; a = [...b, ...c, ...d ? c : [1]];"},
    {"a = b.concat((/* c */ [1]));", "a = [...b, ...(/* c */ [1])];"},
    {"a = b.concat([1], /* c */ d);", "a = [...b, 1].concat(/* c */ d);"},
    {"a = b/* c */.concat([1], d);", "a = [...b, 1]/* c */.concat(d);"},
    // The others take nothing but the receiver.
    {"a = b.slice();", "a = [...b];"},
    {"a = b.slice(0b0);", "a = [...b];"},
    {"a = (( (( (( b )).slice ))(0.00, ) ));", "a = (( (( [...(( b ))] )) ));"},
    {"a = (b?.c).slice();", "a = [...(b?.c)];"},
    {"a = (/* c */ b).slice();", "a = [...(/* c */ b)];"},
    {"b()\na.slice();", "b()\n;[...a];"},
    {"a = b.toSpliced();", "a = [...b];"},
    {"a = 'bc'.split('');", "a = [...'bc'];"},
    {"const c = `d`; a = c.split((\"\"));", "const c = `d`; a = [...c];"},
    {"const c = 'd' as const; a = c.split('');", "const c = 'd' as const; a = [...c];"},
    {"let c = 'd'; a = c.split('');", "let c = 'd'; a = [...c];"},
    {"a = ('b' as B).split('');", "a = [...('b' as B)];"},
    {"a = ('b' + 'c').split('');", "a = [...('b' + 'c')];"},
  } {
    assertFixSnapshot(t, rule, row[0], row[1])
  }
  for _, source := range []string{
    "a = Array.from(/* c */ b);",
    "a = Array.from((/* c */ [1]));",
    "a = Array.from<string>(b);",
    "a = [1].concat(/* c */ 2);",
    "a = [1].concat([2, /* c */], [3]);",
    "a = b.concat((/* c */ []));",
    "a = b.concat((/* c */ [,]));",
    "a = b.concat(/* c */ [1], d);",
    "a = b/* c */.concat(1);",
    "a = b.concat(...c, 1);",
    "a = b.slice(/* c */);",
    "a = b.toSpliced(/* c */);",
  } {
    assertReportOnlySnapshot(t, rule, source)
  }
  for source, want := range map[string]string{
    "a = b.split('');":            "a = [...b];",
    "a = (b + c).split('');":      "a = [...(b + c)];",
    "a = '\U0001f984'.split('');": "a = [...'\U0001f984'];",
    "a = '\\ud83d'.split('');":    "a = [...'\\ud83d'];",
    "a = 'b'.split(/* c */ '');":  "a = [...'b'];",
  } {
    assertSuggestionSnapshot(t, rule, source, "Use `...` operator.", want)
  }

  const isArray, isNoArray = "First argument is an `array`.", "First argument is not an `array`."
  const asks, spreadsAll = "Test first argument with `Array.isArray(…)`.", "Spread all unknown arguments."
  for source, want := range map[string][][2]string{
    "a = b.concat(c, 2, [3], d);": {
      {isArray, "a = [...b, ...c, 2, 3].concat(d);"},
      {isNoArray, "a = [...b, c, 2, 3].concat(d);"},
      {asks, "a = [...b, ...(Array.isArray(c) ? c : [c]), 2, 3].concat(d);"},
      {spreadsAll, "a = [...b, ...c, 2, 3, ...d];"},
    },
    "a = b.concat(c(), ...d);": {
      {isArray, "a = [...b, ...c()].concat(...d);"},
      {isNoArray, "a = [...b, c()].concat(...d);"},
    },
    "a = [].concat(b = c);": {{isArray, "a = [...b = c];"}, {isNoArray, "a = [b = c];"}},
    "const c = d, d = c; a = [].concat(c);": {
      {isArray, "const c = d, d = c; a = [...c];"},
      {isNoArray, "const c = d, d = c; a = [c];"},
      {asks, "const c = d, d = c; a = [...(Array.isArray(c) ? c : [c])];"},
    },
  } {
    _, _, findings := runRuleFindingsSnapshot(t, rule, source, nil)
    if len(findings) != 1 || len(findings[0].Suggestions) != len(want) {
      t.Errorf("%q gives %+v, want one finding with %d suggestions", source, findings, len(want))
      continue
    }
    for i, suggestion := range findings[0].Suggestions {
      if got, _ := applyFindingFixesToText(source, []*Finding{{Fix: suggestion.Edits}}); suggestion.Title != want[i][0] || got != want[i][1] {
        t.Errorf("%q suggests %q: %q, want %q: %q", source, suggestion.Title, got, want[i][0], want[i][1])
      }
    }
  }

  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "a.concat(b); a.slice(); a.toSpliced(); a.split('');", []string{"concat", "slice", "toSpliced", "split"}},
    {rule, "Int8Array.from(a); new Array.from(a); from(a); Array['from'](a); Array[from](a); b.from(a); b.Array.from(a); Array.from(); Array.from(a, b); Array.from(...a); Array.from({ length: 1 }); Array?.from(a); Array.from?.(a);", nil},
    {rule, "new a.concat(1); concat(1); a[concat](1); 'a'.concat(b); `${a}`.concat(b); const c = 'd'; c.concat(a); Buffer.concat([a]); a.Buffer.concat([]); a.join(b).concat(c); a.join().concat(b); (a + b).concat(c); a?.b.concat(1);", nil},
    {rule, "a.concat(1); _A.concat(1); FOO.concat(1); A.concat(1); Foo.x.concat(1); a.join(b, c).concat(1);", []string{"concat", "concat", "concat", "concat", "concat", "concat"}},
    {rule, "a.slice; a.slice(1); a.slice(...b); a.slice(0 + 0); a.slice(''); a.slice(null); a.slice(0, 0); const z = 0; a.slice(z); [...a].slice(); arrayBuffer.slice(); blob.slice(); buffer.slice(); file.slice(); class C { d() { this.slice(); } } a?.b.slice();", nil},
    {rule, "new ArrayBuffer(1).slice(); new SharedArrayBuffer(1).slice(0); new Uint8Array(a).slice(); new Float16Array(a).slice(); new BigInt64Array(a).slice();", nil},
    {rule, "new Array(a).slice(); new A(a).slice(); a.buffer.slice(); ''.slice();", []string{"slice", "slice", "slice", "slice"}},
    // The parser repairs each of these.
    {rule, "a.concat(, b);", nil},
    {rule, "a.concat([1, 2);", nil},
    {rule, "a.concat([", nil},
    {rule, "[1.concat(2", nil},
    {rule, "a.slice(", nil},
    {rule, "a. .slice();", nil},
    {rule, "Array.from( , a);", nil},
    {rule, "a.split('", nil},
    {rule, "a.toSpliced(0); a.toSpliced(...b); a.toSpliced(0, 0); [...a].toSpliced(); a?.b.toSpliced();", nil},
    {rule, "a.split(b); a.split(' '); a.split(``); a.split(0); a.split('', 1); a.split(...''); a.split(); const e = ''; a.split(e); const f = 0; f.split(''); a?.b.split(''); class C extends B { d() { super.concat(1); } }", nil},
  })
}
