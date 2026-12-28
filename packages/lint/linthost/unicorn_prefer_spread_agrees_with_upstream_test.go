package linthost

import "testing"

// TestUnicornPreferSpreadAgreesWithUpstream verifies that `unicorn/prefer-spread`
// reads the five calls that a spread replaces.
//
// The rule once read `Array.from` alone. `concat`, `slice`, `toSpliced` and
// `split("")` passed.
//
//  1. Report each call, on its method or, for `Array.from`, as a whole.
//  2. Pass the other calls, receivers and arguments.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its reported texts are compared.
// @evidence contracts/testing.md#independent-expectations The test file of eslint-plugin-unicorn 64.0.0 decides the rows.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in one argument, receiver, name or chain that decides the answer.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornPreferSpreadAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/prefer-spread"
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "a.concat(b); a.slice(); a.toSpliced(); a.split('');", []string{"concat", "slice", "toSpliced", "split"}},

    {rule, "a = Array.from(b); a = ((Array).from)((0, b)); a = Array.from([...b, ...c], ); a = Array.from<string>(/* d */ b);",
      []string{"Array.from(b)", "((Array).from)((0, b))", "Array.from([...b, ...c], )", "Array.from<string>(/* d */ b)"}},
    {rule, "Int8Array.from(a); new Array.from(a); from(a); Array['from'](a); Array[from](a); b.from(a); b.Array.from(a); Array.from(); Array.from(a, b); Array.from(...a); Array.from({ length: 1 }); Array?.from(a); Array.from?.(a);", nil},

    {rule, "[1].concat(2); [].concat([,], []); (( (( [1,] )).concat ))(( [2, 3] ), b); a.concat(); a.concat(...c, 1); a.concat(/* c */ [1], d); (await b).concat(1);",
      []string{"concat", "concat", "concat", "concat", "concat", "concat", "concat"}},
    {rule, "a.concat(1); _A.concat(1); FOO.concat(1); A.concat(1); Foo.x.concat(1); a.join(b, c).concat(1);", []string{"concat", "concat", "concat", "concat", "concat", "concat"}},
    {rule, "new a.concat(1); concat(1); a[concat](1); 'a'.concat(b); `${a}`.concat(b); const c = 'd'; c.concat(a); Buffer.concat([a]); a.Buffer.concat([]); a.join(b).concat(c); a.join().concat(b); (a + b).concat(c); a?.b.concat(1);", nil},

    {rule, "a.slice(0b0); (( (( b )).slice ))(0.00, ); (b?.c).slice(); new Array(a).slice(); new A(a).slice(); a.buffer.slice(); ''.slice();",
      []string{"slice", "slice", "slice", "slice", "slice", "slice", "slice"}},
    {rule, "a.slice; a.slice(1); a.slice(...b); a.slice(0 + 0); a.slice(''); a.slice(null); a.slice(0, 0); const z = 0; a.slice(z); [...a].slice(); arrayBuffer.slice(); blob.slice(); buffer.slice(); file.slice(); class C { d() { this.slice(); } } a?.b.slice();", nil},
    {rule, "new ArrayBuffer(1).slice(); new SharedArrayBuffer(1).slice(0); new Uint8Array(a).slice(); new Float16Array(a).slice(); new BigInt64Array(a).slice();", nil},

    {rule, "a.toSpliced(0); a.toSpliced(...b); a.toSpliced(0, 0); [...a].toSpliced(); a?.b.toSpliced();", nil},

    {rule, "'bc'.split(''); const c = `d`; c.split((\"\")); (b + c).split(''); '\U0001f984'.split('');", []string{"split", "split", "split", "split"}},
    {rule, "a.split(b); a.split(' '); a.split(``); a.split(0); a.split('', 1); a.split(...''); a.split(); const e = ''; a.split(e); const f = 0; f.split(''); a?.b.split(''); class C extends B { d() { super.concat(1); } }", nil},

    // The parser repairs each of these.
    {rule, "a.concat(, b);", nil},
    {rule, "a.concat([1, 2);", nil},
    {rule, "a.concat([", nil},
    {rule, "[1.concat(2", nil},
    {rule, "a.slice(", nil},
    {rule, "a. .slice();", nil},
    {rule, "Array.from( , a);", nil},
    {rule, "a.split('", nil},
  })
}
