package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTestRulesFollowTheBlockThatRunsACall verifies the rules for test runners
// ask which call declares a test, which block runs an assertion and what happens
// to a promise.
//
// The rules once read the last name of a call or the nearest function. So
// supertest's `.expect(200)` was an assertion of Jest, a loop inside a test hid
// its assertions, and `Promise.all` left its queries unhandled.
//
//  1. Give each rule the forms it confused, reported ones beside silent ones.
//  2. Give each rule every name its list of commands, matchers or blocks holds.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations The documented calls of Jest, Vitest, Playwright, Cypress, Storybook and Testing Library decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every reported call stands beside the call of the same name that declares, asserts or returns something else.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or an installed runner.
func TestTestRulesFollowTheBlockThatRunsACall(t *testing.T) {
  type ruleRow struct {
    rule, source string
    want         []string
  }
  library := "import { render, screen, fireEvent, logRoles as show, waitFor as wf } from '@testing-library/react'; import userEvent from '@testing-library/user-event'; "
  namespace := "import * as rtl from '@testing-library/react'; "
  rows := []ruleRow{
    {"jest/no-standalone-expect", "expect(a).toBe(1); describe('d', () => { expect(b).toBe(1); [1].forEach(() => { expect(c).toBe(1); }); });", []string{"expect(a)", "expect(b)", "expect(c)"}},
    {"jest/no-standalone-expect", "beforeEach(() => { expect(a).toBe(1); }); test.each([1])('t', () => { f(() => { expect(b).toBe(1); }); }); it.each`a`('t', () => { expect(c).toBe(1); }); function check() { expect(d).toBe(1); } describe('d', () => { const helper = () => { expect(e).toBe(1); }; }); request(app).get('/').expect(200);", nil},
    {"jest/no-standalone-expect", "describe('d', () => { (() => { expect(a).toBe(1); })(); }); test('t', () => { (() => { expect(b).toBe(1); })(); });", []string{"expect(a)"}},
    {"jest/expect-expect", "test('a', () => { [1].forEach(() => { expect(1).toBe(1); }); }); test('b', () => {}); test.each([1])('c', () => {}); test('d', () => { expect.assertions(1); }); test.todo('e'); test('f', () => { request(app).expect(200); });", []string{"test('b', () => {})", "test.each([1])('c', () => {})", "test('f', () => { request(app).expect(200); })"}},
    {"jest/max-expects", "test('a', () => { f(() => { expect(1); expect(2); expect(3); }); expect(4); expect(5); expect(6); });", []string{"test('a', () => { f(() => { expect(1); expect(2); expect(3); }); expect(4); expect(5); expect(6); })"}},
    {"jest/max-expects", "test('a', () => { expect(1); expect(2); expect(3); expect(4); expect(5); a.expect(6); });", nil},
    {"jest/no-conditional-expect", "test('t', () => { if (a) { expect(1).toBe(1); } b && expect(2).toBe(2); c ? expect(3).toBe(3) : 0; switch (d) { default: expect(4).toBe(4); } try { expect(5).toBe(5); } catch { expect(6).toBe(6); } xs.forEach(() => { if (e) expect(7).toBe(7); }); expect(8).toBe(8) && f; g ?? expect(9); h || expect(10); });", []string{"expect(1)", "expect(2)", "expect(3)", "expect(4)", "expect(6)", "expect(7)", "expect(9)", "expect(10)"}},
    {"jest/no-conditional-expect", "if (a) { test('t', () => { expect(1).toBe(1); }); } function h() { if (a) expect(2); } beforeEach(() => { if (a) expect(3); });", nil},
    {"jest/no-conditional-expect", "test('t', async () => { await a.catch((e) => { expect(1).toBe(1); }); a.then(() => { expect(2).toBe(2); }); }); a.catch(() => { test('u', () => { expect(3); }); });", []string{"expect(1)"}},
    {"jest/valid-expect", "expect(); expect(a, b).toBe(1); expect(c); expect(d).not; expect(e).resolves(); expect(f).not.toBe; (expect(g)).toBe(1); expect(h)!.toBe(1); (expect(i).not as any).toBe(1); expect(j)['toBe'](1); expect(k)[name](1); m[expect(l)]; use(expect(n).toBe); request(app).expect(200, o);", []string{"expect()", "expect(a, b)", "expect(c)", "expect(d).not", "expect(e).resolves", "expect(f).not.toBe", "expect(l)", "expect(n).toBe"}},
    {"jest/valid-expect", "test('t', async () => { expect(a).resolves.toBe(1); expect(b).not.rejects.toThrow('x'); expect(c).toResolve(); expect(d).toReject(); expect(e).resolves.toBe(1).then(f); [expect(g).resolves.toBe(1)]; });", []string{"expect(a).resolves.toBe(1)", "expect(b).not.rejects.toThrow('x')", "expect(c).toResolve()", "expect(d).toReject()", "expect(e).resolves.toBe(1)", "expect(g).resolves.toBe(1)"}},
    {"jest/valid-expect", "test('t', async () => { await expect(a).resolves.toBe(1); await (expect(b).rejects.toThrow('x') as any); await Promise.all([expect(c).toResolve(), expect(d).toReject()]); await expect(e).resolves.toBe(1).catch(f).finally(g); const p = expect(h).resolves.toBe(1); await p; return expect(i).resolves.toBe(1); }); test('u', () => expect(j).resolves.toBe(1));", nil},
    {"jest/valid-describe-callback", "describe('a'); describe('b', async () => {}); describe('c', (done) => {}); describe('d', () => { if (x) { return 1; } return f(); }); describe('e', () => (f()!)); describe('g', () => { return; }); describe('h', function (this: Suite) {}); describe.each([1])('i', (n) => {}); describe('j', () => void f());", []string{"describe('a')", "async () => {}", "done", "return f();", "() => (f()!)"}},
    {"jest/no-conditional-in-test", "test('t', () => { if (a) {} f(() => { b ? 1 : 2; }); switch (c) {} }); if (d) {} describe('d', () => { if (e) {} });", []string{"if (a) {}", "b ? 1 : 2", "switch (c) {}"}},
    {"jest/no-focused-tests", "test.only('a', f); describe.only.each([1])('b', f); test.concurrent.only.each([1])('c', f); fit('d', f); fdescribe('e', f); it('only', f); a.only('f', f);", []string{"test.only('a', f)", "describe.only.each([1])('b', f)", "test.concurrent.only.each([1])('c', f)", "fit('d', f)", "fdescribe('e', f)"}},
    {"jest/no-disabled-tests", "xit('a', f); xtest('b', f); xdescribe('c', f); test.skip.each([1])('d', f); describe.skip('e', f); it('skip', f); a.skip('f', f);", []string{"xit('a', f)", "xtest('b', f)", "xdescribe('c', f)", "test.skip.each([1])('d', f)", "describe.skip('e', f)"}},
    {"jest/no-test-prefixes", "fit('a', f); fdescribe('b', f); xit.each([1])('c', f); xtest('d', f); xdescribe('e', f); test('f', f);", []string{"fit('a', f)", "fdescribe('b', f)", "xit.each([1])('c', f)", "xtest('d', f)", "xdescribe('e', f)"}},
    {"jest/require-to-throw-message", "expect(a).toThrow(); expect(b).not.toThrow(); expect(c).toThrowError(); expect(d).toThrow('x'); expect(e).rejects.toThrow(); f.toThrow();", []string{"expect(a).toThrow()", "expect(c).toThrowError()", "expect(e).rejects.toThrow()"}},
    {"jest/no-identical-title", "test.each(a)('t', f); test.each(b)('t', f); describe.each`a`('t', f); describe.each`b`('t', f); test('u', f); it('u', f); describe('u', f); describe('v', () => { test('u', f); }); test(w, f, 'u'); test(x, f, 'y'); test(z, f, 'y');", []string{"it('u', f)"}},
    {"jest/valid-title", "test('', f); test(' ', f); test(name, f, 'note'); test(`a`, f); describe('b', f); (test.each)(a); test.each(a)('', f);", []string{"test('', f)", "' '", "name", "test.each(a)('', f)"}},
    {"jest/valid-title", "test(' a', f); test(`b `, f); test('Test c', f); fit('it d', f); xdescribe('describe', f); test('tests e', f); it('test f', f); test(' ' + g, f);", []string{"' a'", "`b `", "'Test c'", "'it d'", "'describe'"}},
    {"jest/valid-title", "test.each([1])('a %z', f); test.each([1])('b %s %% %#', f); test.each`c`('d %z', f); test('e %z', f);", []string{"'a %z'"}},
    // Grouping does not take the text out of a concatenation, as the page of the
    // rule says. Upstream reads only the outermost `+`.
    {"jest/valid-title", "test(); test(`${a}`, f); test('a' + b, f); test(a + ('b' + c), f); test.each(a)(`b ${c}`, f); test('' + a, f); test(a + b, f); test(a.b, f); test(a(), f);", []string{"a + b", "a.b", "a()"}},
    // The number of parameters decides, and `this` is none of them.
    {"jest/no-done-callback", "test('a', (done) => {}); beforeEach((finish) => {}); test('b', ({ fail }) => {}); test('c', (d, done) => {}); test('e', function (this: Suite) {}); test.each([a])('f', (done) => {}); test.each([[a, true]])('g', (c, done) => {}); test.each`a`('h', (done) => {}); test.each`a`('i', (row, finish) => {});", []string{"done", "finish", "{ fail }", "finish"}},
    {"jest/no-export", "export const helper = 1; module.exports = helper; test.each(a);", nil},
    {"jest/no-export", "export const a = 1; export { b }; export default c; module.exports = d; exports.e = 1; module.exports.f = 1; module.children = g; exports.h == 1; function k() { const exports = {}; exports.i = 1; } test('t', () => {});", []string{"export const a = 1;", "export { b };", "export default c;", "module.exports = d", "exports.e = 1", "module.exports.f = 1"}},
    // What a namespace or another module exports, the file does not.
    {"jest/no-export", "test('t', () => {}); declare module 'a' { export const b: number; export { c }; } namespace D { export const e = 1; }", nil},
    {"jest/no-export", "test('t', () => {}); exports['a'] = 1; export namespace B { export const c = 1; } export import d = e;", []string{"exports['a'] = 1", "export namespace B { export const c = 1; }", "export import d = e;"}},
    // The condition itself runs in every case.
    {"jest/no-conditional-expect", "test('t', () => { if (expect(1).toBe(1)) { expect(2); } expect(3) ? expect(4) : 0; switch (expect(5)) {} });", []string{"expect(2)", "expect(4)"}},
    {"jest/no-test-return-statement", "test('t', () => { if (a) return; f(() => { return 1; }); return b; });", []string{"return b;"}},
    {"jest/prefer-to-have-length", "expect(a.length).toBe(1); expect(b.length).not.toEqual(1); expect(c.length).toStrictEqual(1); expect(d.length).toBeGreaterThan(1); expect(e).toBe(1);", []string{"expect(a.length).toBe(1)", "expect(b.length).not.toEqual(1)", "expect(c.length).toStrictEqual(1)"}},

    {"playwright/no-standalone-expect", "expect(a).toBe(1); test.describe.only('d', () => { expect.soft(b).toBe(1); }); test('t', async () => { await test.step('s', async () => { expect(c).toBe(1); }); }); test.beforeEach(() => { expect(d).toBe(1); }); test.fail('u', () => { expect(e).toBe(1); });", []string{"expect(a)", "expect.soft(b)"}},
    {"playwright/expect-expect", "test.slow(); test.skip(a, 'b'); test.skip(({ c }) => c, 'd'); test.fail('e', () => {}); test.describe.only('f', () => {}); test.step.skip('g', () => {}); test('h', () => { expect.poll(i).toBe(1); }); test.fail.only('j', () => {});", []string{"test.fail('e', () => {})", "test.fail.only('j', () => {})"}},
    {"playwright/no-conditional-expect", "test('t', () => { if (a) expect.soft(1).toBe(1); b || expect.poll(2).toBe(2); expect(3).toBe(3); }); test.describe.skip('d', () => { if (a) expect(4); });", []string{"expect.soft(1)", "expect.poll(2)"}},
    {"playwright/no-conditional-in-test", "test('t', () => { if (a) {} f(() => { b ? 1 : 2; }); switch (c) {} }); test.describe.only('d', () => { if (d) {} });", []string{"if (a) {}", "b ? 1 : 2", "switch (c) {}"}},
    {"playwright/no-duplicate-hooks", "test.beforeEach(a); test.describe('d', () => { test.beforeEach(b); test.beforeEach(c); test.afterEach(d); }); test.describe('e', () => { test.beforeEach(f); }); test.beforeEach(g);", []string{"test.beforeEach(c)", "test.beforeEach(g)"}},
    {"playwright/no-focused-test", "test.only('a', f); test.describe.only('b', f); test.describe.parallel.only('c', f); a.only('d', f); test('only', f);", []string{"test.only('a', f)", "test.describe.only('b', f)", "test.describe.parallel.only('c', f)"}},
    {"playwright/valid-expect", "expect(); expect(a, 'm').toBe(1); expect(b, 'm', 1); expect.soft(); expect.poll(c).toBe(1); d.expect();", []string{"expect()", "expect(b, 'm', 1)", "expect.soft()"}},
    {"playwright/valid-title", "test.describe(() => {}); test.describe.configure({ mode: 'parallel' }); test.slow(); test.skip(a, 'b'); test('', f); test.describe(); test.skip('', () => {}); test(`${a}`, f); test.describe('a' + b, f); test(c, f); test(c.d, f); const e = '', g = 'g', h = 1; test(e, f); test(g, f); test(h, f);", []string{"test('', f)", "test.skip('', () => {})", "test(e, f)", "1"}},
    {"playwright/valid-title", "test(' a', f); test('test b', f); test.describe('describe c', f); test.step('', f); test.step('d ', f); test.step(name, f); test.step(1, f);", []string{"' a'", "'test b'", "'describe c'", "test.step('', f)", "'d '"}},
    // The page of the rule leaves a `let` alone, which upstream follows to its last
    // assignment above the call.
    {"playwright/valid-title", "let a = 'b'; a = ''; test(a, f);", nil},
    {"playwright/valid-describe-callback", "test.describe.configure({ mode: 'serial' }); test.describe('a'); test.describe('b', async () => {}); test.describe(() => {}); test.describe('c', ({ page }) => { return page; });", []string{"test.describe('a')", "async () => {}", "{ page }", "return page;"}},
    {"playwright/require-to-throw-message", "expect(a).toThrow(); expect(b).not.toThrow(); expect(c).toThrowError(); expect(d).toThrow('x'); e.toThrow();", []string{"expect(a).toThrow()", "expect(c).toThrowError()"}},
    {"playwright/prefer-to-have-count", "async () => { expect(await a.count()).toBe(1); expect(await b.count()).not.toBe(1); expect(c.count()).toBe(1); expect(await d.count()).toEqual(1); expect(await e.count()).toStrictEqual(1); expect(await f.all()).toHaveLength(1); expect(await g.count()).toBeGreaterThan(1); expect(await h.all()).toBe(1); expect(await Promise.all([i])).toHaveLength(1); };", []string{"expect(await a.count()).toBe(1)", "expect(await b.count()).not.toBe(1)", "expect(await d.count()).toEqual(1)", "expect(await e.count()).toStrictEqual(1)", "expect(await f.all()).toHaveLength(1)"}},
    {"playwright/prefer-to-have-length", "async () => { expect(await a.length()).toBe(1); };", nil},
    {"playwright/prefer-to-have-length", "expect(a.length).toBe(1); expect(b.length).not.toStrictEqual(1); expect(c.length).toEqual(1); expect(d.length).toBeGreaterThan(1);", []string{"expect(a.length).toBe(1)", "expect(b.length).not.toStrictEqual(1)", "expect(c.length).toEqual(1)"}},
    {"playwright/prefer-web-first-assertions", "async () => { expect(await a.isVisible()).not.toBe(true); expect(b.isVisible()).toBe(true); expect(await c.isHidden()).toBeTruthy(); expect((await d.isChecked())).toBeFalsy(); expect(await a.count()).toBe(1); expect(e.getAttribute('f')).toBe('g'); expect(await isVisible()).toBe(true); expect(await a.isVisible()).toBeDefined(); };", []string{"expect(await a.isVisible()).not.toBe(true)", "expect(b.isVisible()).toBe(true)", "expect(await c.isHidden()).toBeTruthy()", "expect((await d.isChecked())).toBeFalsy()"}},
    {"playwright/require-to-pass-timeout", "expect(a).toPass(); expect(b).toPass({ intervals: [1] }); expect(c).toPass({ timeout: 1 }); expect(d).toPass({ timeout }); expect(e).toPass(options); route.toPass();", []string{"expect(a).toPass()", "expect(b).toPass({ intervals: [1] })"}},
    // The spread may hold a timeout.
    {"playwright/require-to-pass-timeout", "expect(a).toPass({ ...retry }); expect(b).toPass({});", []string{"expect(b).toPass({})"}},
    {"playwright/no-skipped-test", "test.skip('a', f); test.describe.skip('b', f); test.step.skip('c', f); test.skip(d, 'e'); test.step('skip', f); a.skip('g', f);", []string{"test.skip('a', f)", "test.describe.skip('b', f)", "test.step.skip('c', f)", "test.skip(d, 'e')"}},

    {"vitest/no-standalone-expect", "expect(a).toBe(1); suite('s', () => { expect(b).toBe(1); }); test.beforeEach(() => { expect(c).toBe(1); }); test('t', () => { f(() => { assert(d); expect.poll(e).toBe(1); }); }); expectTypeOf(g).toBeNumber(); assert.equal(h, 1); function check() { expect(i).toBe(1); }", []string{"expect(a)", "expect(b)", "expectTypeOf(g)", "assert.equal(h, 1)"}},
    {"vitest/no-conditional-expect", "test('t', () => { for (const x of xs) { expect(x).toBe(1); } try { expect(1).toBe(1); } catch { expect(2).toBe(2); } while (a) expect(3); }); beforeEach(() => { if (a) expect(4); });", []string{"expect(x)", "expect(2)", "expect(3)"}},
    {"vitest/no-done-callback", "test('a', (done) => {}); test('b', (finish) => { finish(); }); test('c', (context) => { context.skip(); }); test('d', ({ x }) => { x(); }); test.each([1])('e', (done) => {}); test.for([1])('f', (n) => { n(); }); beforeEach((done) => {});", []string{"done", "finish", "done"}},
    {"vitest/valid-describe-callback", "describe.todo('a'); describe('b'); suite('c', async () => {}); suite('d', (done) => {}); describe.each([1])('e', (n) => {}); describe.for([1])('f', (n) => {});", []string{"describe('b')", "async () => {}", "done"}},
    {"vitest/valid-expect", "async () => { expect(a).resolves.toBe(1); expect.poll(b).toBe(1); await expect(c).rejects.toBe(1); await expect.poll(d).toBe(1); return expect.poll(e).toBe(1); };", []string{"expect(a).resolves.toBe(1)", "expect.poll(b).toBe(1)"}},
    {"vitest/valid-expect", "expect(); expect(a); expect(b).not; expect(c).not.toBe; expect(d, 'message').toBe(1); expect.soft(e).toBe(1); expect.soft(f); expectTypeOf<string>().toBeString(); expectTypeOf(g); (expect(h)).toBe(1);", []string{"expect()", "expect(a)", "expect(b)", "expect(c)", "expect.soft(f)", "expectTypeOf(g)"}},
    {"vitest/valid-expect", "async () => { await expect.element(a).toBeVisible(); expect.element(b).toBeVisible(); };", []string{"expect.element(b).toBeVisible()"}},
    {"vitest/expect-expect", "test('a', async () => { await expect.element(b).toBeVisible(); }); test('c', () => { expect.unreachable(); }); test('d', () => { run(); });", []string{"test('d', () => { run(); })"}},
    // Only the body of a loop may run no time at all.
    {"vitest/no-conditional-expect", "test('t', () => { while (expect(1)) { expect(2); } do { expect(3); } while (a); });", []string{"expect(2)"}},
    {"vitest/valid-title", "const my = test.extend({}); test.override({}); test.scoped({}); test(); test(f); describe('', f); test.each`a`('b', f); test(`${a}`, f); describe('a' + b, f); test(' ', f);", []string{"f", "describe('', f)", "' '"}},
    {"vitest/valid-title", "test('a ', f); it('it b', f); describe('Describe c', f); it('test d', f);", []string{"'a '", "'it b'", "'Describe c'"}},
    {"vitest/no-identical-title", "test.each(a)('t', f); test.for(b)('t', f); describe.each`a`('t', f); suite.for(c)('t', f); test('u', f); it('u', f); suite('u', f); describe('v', () => { test('u', f); });", []string{"'u'"}},
    {"vitest/no-test-return-statement", "test('t', () => { if (a) return; f(() => { return 1; }); return b; });", []string{"return b;"}},
    {"vitest/no-focused-tests", "fit('a', f); fdescribe('b', f); test.only.each([1])('c', f); suite.only('d', f); it('only', f);", []string{"fit('a', f)", "fdescribe('b', f)", "test.only.each([1])('c', f)", "suite.only('d', f)"}},
    {"vitest/no-disabled-tests", "xit('a', f); xtest('b', f); xdescribe('c', f); test.todo('d'); describe.skip('e', f); it('skip', f);", []string{"xit('a', f)", "xtest('b', f)", "xdescribe('c', f)", "test.todo('d')", "describe.skip('e', f)"}},

    {"testing-library/await-async-queries", library + "async function t() { await Promise.all([screen.findByText('a'), b]); const p = screen.findByText('c'); await p; const q = screen.findByText('d'); screen.findByText('e'); [screen.findByText('f')]; c ? await screen.findByText('g') : 0; return d ? screen.findByText('h') : i; } const f = () => screen.findByText('j');", []string{"screen.findByText('d')", "screen.findByText('e')", "screen.findByText('f')"}},
    {"testing-library/await-async-queries", library + "async function t() { const p = screen.findByText('a'); { const p = 1; await p; } } async function u() { const p = screen.findByText('b'); await Promise.allSettled([p]); }", []string{"screen.findByText('a')"}},
    {"testing-library/await-async-queries", library + "screen.findByText('a').then(b); screen.findByText('c').then; screen.findByText('d').catch(e); async () => { await Promise.all(f, [screen.findByText('g')]); await (screen.findByText('h') ? i : j); };", []string{"screen.findByText('c')", "screen.findByText('d')", "screen.findByText('g')", "screen.findByText('h')"}},
    {"testing-library/await-async-utils", library + "async function t() { wf(() => {}); await wf(() => {}); return Promise.race([wf(a)]); }", []string{"wf(() => {})"}},
    {"testing-library/await-async-events", library + "async function t() { const user = userEvent.setup(); user.click(a); await user.click(b); await Promise.all([user.click(c)]); }", []string{"user.click(a)"}},
    {"testing-library/no-debugging-utils", library + "import { debug } from 'debug'; const view = render(<a />); view.debug(); const { debug: log } = view; log(); const { logTestingPlaygroundURL } = screen; logTestingPlaygroundURL(); show(); debug(); logger.debug();", []string{"view.debug()", "log()", "logTestingPlaygroundURL()", "show()"}},
    {"testing-library/no-debugging-utils", namespace + "rtl.prettyDOM(); rtl.screen.debug(); other.prettyDOM();", []string{"rtl.prettyDOM()", "rtl.screen.debug()"}},
    {"testing-library/no-wait-for-side-effects", library + "wf(() => { fireEvent.click(a); }); wf(() => { b(); });", []string{"wf"}},
    {"testing-library/no-wait-for-side-effects", namespace + "rtl.waitFor(() => { rtl.fireEvent.click(a); });", []string{"waitFor"}},
    {"testing-library/prefer-find-by", library + "wf(() => { screen.getByText('a'); }); wf(() => { screen.queryByText('b'); });", []string{"wf"}},

    {"storybook/await-interactions", "const user = userEvent.setup(); async function play() { userEvent.click(a); await Promise.all([userEvent.click(b), waitFor(c)]); expect(d).not.toBe(1); expect(e).toBe(1); await expect(f).toBe(1); return expect(g).toBe(1); }", []string{"userEvent.click(a)", "expect(d).not.toBe(1)", "expect(e).toBe(1)"}},
    {"storybook/await-interactions", "async function play() { const p = userEvent.click(a); await p; await (userEvent.click(b) as any); userEvent.click(c).then(f); await (x ? userEvent.click(d) : 0); const q = userEvent.click(e); }", []string{"userEvent.click(e)"}},
    {"storybook/prefer-pascal-case", "export default { includeStories: /^STORY/i }; export const storyOne = {}; export const data = {};", []string{"storyOne"}},
    {"storybook/prefer-pascal-case", "export default { includeStories: /ory/y }; export const story = {}; export const oryx = {};", []string{"oryx"}},
    {"storybook/prefer-pascal-case", "export default { includeStories: ['one', /^t/], excludeStories: 'two' }; export const one = {}; export const two = {}; export const three = {}; export const four = {};", []string{"one", "three"}},
    {"storybook/prefer-pascal-case", "export default { excludeStories: names }; export const lower = {};", nil},
    {"storybook/prefer-pascal-case", "export default { includeStories: /(?=a)/ }; export const lower = {};", nil},
    {"storybook/story-exports", "export default { includeStories: [] }; export const A = {};", []string{"export default { includeStories: [] };"}},
    {"storybook/story-exports", "export default { includeStories: names }; export const A = {};", nil},

    {"cypress/no-assigning-return-values", "const a = cy.get('a'); const s = cy.stub(); const p = cy.spy(o, 'm').as('x'); let b; b = cy.wrap(1); const c = cy.get('c') as any; const d = cy;", []string{"a = cy.get('a')", "b = cy.wrap(1)", "c = cy.get('c') as any"}},
    // These return a value and queue no command.
    {"cypress/no-assigning-return-values", "const a = cy.now('task'); const b = cy.state('window'); const c = d ? cy.get('e') : cy.get('f'); const g = d ? cy.now('h') : i;", []string{"c = d ? cy.get('e') : cy.get('f')"}},
    {"cypress/no-unnecessary-waiting", "const ms = 500; cy.wait(ms); const alias = '@a'; cy.wait(alias); let later = 1; cy.wait(later); cy.get('b').wait(2);", []string{"cy.wait(ms)", "cy.get('b').wait(2)"}},
    {"cypress/require-data-selectors", "const sel = '[data-x]'; function f() { const sel = '.a'; cy.get(sel); } cy.get((sel)); let m = '.b'; cy.get(m); const u = v, v = u; cy.get(u); cy.get('@alias'); cy.get(`.c`); const w = sel; cy.get(w); const { x } = '.d'; cy.get(x);", []string{"sel", "`.c`"}},
    {"cypress/no-async-tests", "it('a', async () => {}); specify('b', async () => {}); test.only('c', async () => {}); it('d', () => {}); before(async () => {});", []string{"async () => {}", "async () => {}", "async () => {}"}},
    {"cypress/no-async-tests", "it('a', (async () => {})); (it as any)('b', (async () => {}) as any); it('c', (() => {}));", []string{"async () => {}", "async () => {}"}},
    {"cypress/no-async-before", "before(async () => {}); beforeEach((async () => {})); after(async () => {});", []string{"async () => {}", "async () => {}"}},
    {"cypress/unsafe-to-chain-command", "(cy.get('a').click()).type('b'); (cy.get('c').click() as any).type('d'); log(cy.get('e').click().length); cy.get('f').click().length;", []string{"cy.get('a').click()", "cy.get('c').click()"}},
    {"cypress/no-pause", "(cy.pause)(); (cy as any).pause(); cy!.pause(); a.pause();", []string{"(cy.pause)()", "(cy as any).pause()", "cy!.pause()"}},
    {"cypress/no-and", "(cy.get('a') as any).and('b'); (cy.get('a').should('b') as any).and('c');", []string{"(cy.get('a') as any).and('b')"}},
    {"cypress/no-chained-get", "(cy.get('a') as any).get('b'); (cy.contains('a') as any).get('b');", []string{"(cy.get('a') as any).get('b')"}},
    {"cypress/assertion-before-screenshot", "(cy.get('a').should('b') as any); cy.screenshot();", nil},
    {"cypress/assertion-before-screenshot", "(cy.get('a') as any); cy.screenshot();", []string{"cy.screenshot()"}},

    {"react/only-export-components", "export const store = createStore(); export const X = React.createContext(0); export const Y = createContext(0); export const C = () => <a />; export enum E { A } export declare enum F { A }", []string{"store", "E", "X", "Y"}},
    {"react/only-export-components", "export const store = createStore();", nil},
  }

  for _, method := range []string{"isVisible", "isHidden", "isEnabled", "isDisabled", "isEditable", "isChecked", "allInnerTexts", "allTextContents", "getAttribute", "innerText", "inputValue", "textContent"} {
    assertion := "expect(await a." + method + "()).toEqual(b)"
    rows = append(rows, ruleRow{"playwright/prefer-web-first-assertions", "async () => { " + assertion + "; };", []string{assertion}})
  }
  for _, method := range []string{"check", "clear", "click", "dblclick", "dragAndDrop", "dragTo", "fill", "hover", "selectOption", "selectText", "setChecked", "tap", "uncheck"} {
    rows = append(rows, ruleRow{"playwright/no-force-option", "page." + method + "(a, { force: true }); page." + method + "(a, { force: false });", []string{"force: true"}})
  }
  for _, method := range []string{"goBack", "goForward", "reload", "waitForNavigation"} {
    rows = append(rows, ruleRow{"playwright/no-networkidle", "page." + method + "({ waitUntil: 'networkidle' }); page." + method + "({ waitUntil: 'load' });", []string{"'networkidle'"}})
  }
  for _, method := range []string{"goto", "setContent", "waitForURL"} {
    rows = append(rows, ruleRow{"playwright/no-networkidle", "page." + method + "('networkidle', { waitUntil: 'networkidle' });", []string{"'networkidle'"}})
  }
  for _, method := range []string{"click", "dblclick", "fill", "check", "uncheck", "hover", "press", "selectOption", "setInputFiles", "textContent", "innerText", "innerHTML", "isVisible"} {
    rows = append(rows, ruleRow{"playwright/prefer-locator", "page." + method + "('a'); page.locator('a')." + method + "();", []string{"page." + method + "('a')"}})
  }
  for _, method := range []string{"check", "click", "dblclick", "focus", "rightclick", "select", "trigger", "type"} {
    command := "cy.get('a')." + method + "({ force: true })"
    rows = append(rows, ruleRow{"cypress/no-force", command + "; cy.get('a')." + method + "({ force: false });", []string{command}})
  }
  for _, method := range []string{"blur", "check", "clear", "click", "dblclick", "each", "focus", "rightclick", "screenshot", "scrollIntoView", "scrollTo", "select", "selectFile", "spread", "submit", "trigger", "type", "uncheck", "within"} {
    command := "cy.get('a')." + method + "()"
    rows = append(rows, ruleRow{"cypress/unsafe-to-chain-command", command + ".should('b'); " + command + ";", []string{command}})
  }
  for _, name := range []string{"waitFor", "waitForElementToBeRemoved", "wait", "waitForElement", "waitForDomChange", "findByText", "canvas.findByRole", "Story.play"} {
    rows = append(rows, ruleRow{"storybook/await-interactions", "async () => { " + name + "(a); await " + name + "(b); };", []string{name + "(a)"}})
  }

  for _, row := range rows {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, "/virtual/main.tsx", row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
