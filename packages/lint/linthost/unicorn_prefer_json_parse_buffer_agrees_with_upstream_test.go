package linthost

import "testing"

// TestUnicornPreferJsonParseBufferAgreesWithUpstream verifies that
// `unicorn/prefer-json-parse-buffer` finds the encoding of a file that is read
// for `JSON.parse` alone.
//
// The rule once reported `JSON.parse(value.toString())`, which upstream never
// does, and passed every read of a file.
//
//  1. Report the encoding in each spelling, through `await` and variables.
//  2. Pass other methods, encodings and options, and a value that something else
//     reads, sets or exports.
//  3. Drop the argument by a suggestion.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its findings and the suggested text are compared.
// @evidence contracts/testing.md#independent-expectations The test file of eslint-plugin-unicorn 64.0.0 decides the authored rows.
// @evidence contracts/testing.md#distinguishing-cases Each passed form differs from a reported one in one method, option, optional token, reader or writer.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornPreferJsonParseBufferAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/prefer-json-parse-buffer"
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "JSON.parse(await a.readFile(b, 'utf8')); JSON.parse(a.readFileSync(b, 'UTF-8',)); async function f() { JSON.parse(await (a['readFile'](b, `utf8`))); }", []string{"'utf8'", "'UTF-8'", "`utf8`"}},
    {rule, "const c = 'utF8', d = 8, e = 'encoding', f = 'readFile'; JSON.parse(a.readFile(b, c)); JSON.parse(a.readFile(b, `utf${d}`)); JSON.parse(a[f](b, { [e]: c }));", []string{"c", "`utf${d}`", "{ [e]: c }"}},
    {rule, "const encoding = 'utf8', c = { encoding }; JSON.parse(a.readFile(b, { encoding: 'utf8' })); JSON.parse(a.readFile(b, { encoding })); JSON.parse(a.readFile(b, c)); JSON.parse(a.readFile(b, { ...({ encoding: 'utf8' }) }));", []string{"{ encoding: 'utf8' }", "{ encoding }", "c", "{ ...({ encoding: 'utf8' }) }"}},
    {rule, "const c = 'utf8' as const, d = { encoding: 'utf8' } as const; let e = 'utf8'; JSON.parse(a.readFile(b, c)); JSON.parse(a.readFile(b, d)); JSON.parse(a.readFile(b, e)); JSON.parse(a.readFile(b, 'utf' + '8')); JSON.parse(a.readFile(b, { ...(d as {}), }));", []string{"c", "d", "e", "'utf' + '8'"}},
    {rule, "const c = a.readFile(b, 'utf8'); async function f() { let d = await await c; { const c = 1; var e = d; JSON.parse(e); } }", []string{"'utf8'"}},

    {rule, "JSON.parse(a.toString()); JSON.parse(a); JSON.parse(); JSON.parse(a.readFile(b)); JSON.parse(a.readFile(b, 'utf8', c)); JSON.parse(a.readFile(...b, 'utf8')); JSON.parse(a.readFile(b, ...'utf8')); JSON.parse(a.writeFile(b, 'utf8')); JSON.parse(readFile(b, 'utf8'));", nil},
    {rule, "JSON.parse(a.readFile?.(b, 'utf8')); JSON.parse(a?.readFile(b, 'utf8')); JSON.parse?.(a.readFile(b, 'utf8')); JSON?.parse(a.readFile(b, 'utf8')); window.JSON.parse(a.readFile(b, 'utf8')); JSON.stringify(a.readFile(b, 'utf8')); JSON.parse(a.readFile(b, 'utf8'), c); { const JSON = d; JSON.parse(a.readFile(b, 'utf8')); }", nil},
    {rule, "const c = `${d}`, d = `${c}`, e = f, f = e; JSON.parse(a.readFile(b, 'buffer')); JSON.parse(a.readFile(b, 8)); JSON.parse(a.readFile(b, c)); JSON.parse(a.readFile(b, e)); JSON.parse(a.readFile(b, g)); JSON.parse(a.readFile(b, `utf${g}`)); let h = 'utf8'; h = g; JSON.parse(a.readFile(b, h));", nil},
    {rule, "JSON.parse(a.readFile(b, { encoding: 'gbk' })); JSON.parse(a.readFile(b, { encoding: 'utf8', signal })); JSON.parse(a.readFile(b, { ...c })); JSON.parse(a.readFile(b, { flag: 'utf8' })); JSON.parse(a.readFile(b, { encoding() {} })); JSON.parse(a.readFile(b, {}));", nil},
    {rule, "const c = a.readFileSync(b, 'utf8'); f(c); JSON.parse(c); let d = a.readFileSync(b, 'utf8'); d = '1'; JSON.parse(d); var e = a.readFileSync(b, 'utf8'); var e = '1'; JSON.parse(e);", nil},
    {rule, "export const c = a.readFileSync(b, 'utf8'); JSON.parse(c); const d = a.readFileSync(b, 'utf8'); JSON.parse(d); export { d }; const { e } = a.readFileSync(b, 'utf8'); JSON.parse(e); for (const f of g) JSON.parse(f); function h(i) { JSON.parse(i); }", nil},
  })
  assertSuggestionSnapshot(t, rule, "JSON.parse(a.readFileSync(b, 'utf8',));", "Read the file without an encoding.", "JSON.parse(a.readFileSync(b,));")
}
