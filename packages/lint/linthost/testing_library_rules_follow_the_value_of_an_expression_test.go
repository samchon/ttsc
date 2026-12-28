package linthost

import (
  "encoding/json"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTestingLibraryRulesFollowTheValueOfAnExpression verifies the Testing
// Library rules ask what an expression stands for, not how it is spelled.
//
// They once took every `user` of a file for that of userEvent and the `not` of
// an outer assertion for the inner one. A query behind `await`, `within(x)` or a
// variable was unknown to them.
//
//  1. Read each query, helper and element in the forms a test can write.
//  2. Put the same names of other objects beside them.
//  3. Compare the reported texts, in order.
//  4. Check test ids of components, whose files import no Testing Library.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations The documents of Testing Library, jest-dom and ECMAScript scoping decide what each authored expression holds and which matcher asks for presence.
// @evidence contracts/testing.md#distinguishing-cases Every reported form stands beside one that differs in the object, the matcher, the negation or the handling of the promise.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program, a DOM or an installed library.
func TestTestingLibraryRulesFollowTheValueOfAnExpression(t *testing.T) {
  run := func(rule, options, fileName, source string) []string {
    t.Helper()
    engine, err := newRuleSnapshotEngine("testing-library/"+rule, json.RawMessage(options))
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, fileName, source)}, nil) {
      got = append(got, source[finding.Pos:finding.End])
    }
    return got
  }

  const library = "import { render, screen, within, act, cleanup, fireEvent, waitFor, waitForElementToBeRemoved } from '@testing-library/react'; import userEvent from '@testing-library/user-event'; "
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"await-async-events", library + "test('t', () => { const user = userEvent.setup(); user.click(a); }); test('u', () => { const user = new User(); user.save(); });", []string{"user.click(a)"}},
    {"await-async-events", library + "async function t() { await (ready && userEvent.click(a)); const b = x ?? userEvent.click(c); ready && userEvent.click(d); }", []string{"userEvent.click(c)", "userEvent.click(d)"}},
    {"await-async-queries", library + "async function t() { let p; p = screen.findByText('a'); await p; screen.findByText('b')['then'](c); screen.findByText('d') && e; } function f() { return a ?? screen.findByText('g'); }", []string{"screen.findByText('d')"}},
    {"await-async-queries", library + "within(x).findByText('a'); render(<A />).findByText('b'); root.findByText('c');", []string{"within(x).findByText('a')", "render(<A />).findByText('b')"}},
    {"await-async-utils", library + "page.waitFor(1); waitFor(a);", []string{"waitFor(a)"}},

    // The outer `not` belongs to the call that throws.
    {"prefer-implicit-assert", library + "async function t() { expect(() => expect(screen.getByText('a')).toBeInTheDocument()).not.toThrow(); expect(screen.getByText('b')).not.toBeInTheDocument(); expect(await screen.findByText('c')).toBeInTheDocument(); expect(screen.queryByText('d')).toBeInTheDocument(); }", []string{"expect(screen.getByText('a')).toBeInTheDocument()", "expect(await screen.findByText('c')).toBeInTheDocument()"}},
    {"prefer-presence-queries", library + "expect(() => expect(screen.getByText('a')).toBeInTheDocument()).not.toThrow(); expect(screen.getByText('b')).toBeNull(); expect(screen.getByText('c')).toBeFalsy(); expect(screen.queryByText('d')).toBeTruthy(); expect(screen.queryByText('e')).toBeDefined(); expect(screen.queryByText('f')).not.toBeNull(); expect(screen.queryByText('g')).toBeNull(); expect(screen.getByText('h')).toBeVisible(); expect(screen.getByText('i')).not.toBeTruthy();", []string{"screen.getByText('b')", "screen.getByText('c')", "screen.queryByText('d')", "screen.queryByText('e')", "screen.queryByText('f')", "screen.getByText('i')"}},
    {"prefer-explicit-assert", library + "async function t() { await screen.findByText('a'); screen.getByText('b'); const c = await screen.findByText('d'); screen.queryByText('e'); }", []string{"screen.findByText('a')", "screen.getByText('b')"}},

    // `findBy*` waits for the element and for nothing about it.
    {"prefer-find-by", library + "waitFor(() => expect(screen.getByRole('a')).toHaveValue('b')); waitFor(() => expect(screen.getByText('a')).not.toBeInTheDocument());", nil},
    {"prefer-find-by", library + "waitFor(() => expect(screen.getByText('a')).toBeTruthy());", []string{"waitFor"}},
    {"prefer-query-by-disappearance", library + "waitForElementToBeRemoved(() => screen.getByText('a')); waitForElementToBeRemoved(() => screen.queryByText('b'));", []string{"waitForElementToBeRemoved"}},
    {"prefer-query-by-disappearance", library + "waitForElementToBeRemoved(screen.getByText('a')); waitForElementToBeRemoved(screen.queryByText('b'));", []string{"waitForElementToBeRemoved"}},
    {"prefer-query-by-disappearance", library + "waitFor(() => expect(screen.getByText('a')).toBeNull()); waitFor(() => expect(screen.getByText('b')).toBeTruthy());", []string{"waitFor"}},

    {"prefer-screen-queries", library + "render(<A />).getByText('a'); within(b).getByText('c'); screen.getByText('d');", []string{"render(<A />).getByText('a')"}},
    {"prefer-user-event", library + "fireEvent.click(c); rtl.click(d); other.fireEvent.click(d);", []string{"fireEvent.click(c)"}},
    {"no-await-sync-events", library + "async function t() { await fireEvent(a, b); await other.click(c); }", []string{"fireEvent(a, b)"}},
    {"no-manual-cleanup", library + "server.cleanup(); cleanup(); { const cleanup = g(); cleanup(1); }", []string{"cleanup()"}},
    {"no-render-in-lifecycle", library + "beforeEach(() => { root.render(<A />); render(<B />); }); test('t', () => { render(<C />); });", []string{"render(<B />)"}},
    {"no-debugging-utils", "import { logDOM } from '@testing-library/dom'; logDOM(a); console.logDOM(b);", []string{"logDOM(a)"}},
    {"no-global-regexp-flag-in-query", library + "screen.getByRole('button', { name: /save/g }); const p = /a/g; screen.getByText(p); screen.getByRole('button', { name: /save/i }); screen.getByText(/a/);", []string{"/save/g", "p"}},

    // Upstream reports it beside other code too, unless isStrict is off.
    {"no-unnecessary-act", library + "act(() => { store.set(1); fireEvent.click(a); }); act(() => { store.set(2); });", []string{"act"}},
    {"no-unnecessary-act", "import React from 'react'; import { fireEvent } from '@testing-library/react'; React.act(() => { fireEvent.click(a); }); Other.act(() => { fireEvent.click(a); });", []string{"React.act"}},

    {"no-node-access", library + "async function t() { const a = screen.getByText('a'); a.parentElement; (await screen.findByText('b')).firstChild; screen.getByText('c')!.children; (screen.getByText('d') as any).nextSibling; screen.getAllByText('e')[0].closest('f'); }", []string{"a.parentElement", "(await screen.findByText('b')).firstChild", "screen.getByText('c')!.children", "(screen.getByText('d') as any).nextSibling", "screen.getAllByText('e')[0].closest"}},
    {"no-node-access", library + "document.body.firstChild; let a = screen.getByText('a'); a = document.body; a.firstChild; screen.getAllByText('b').children;", nil},
    {"no-container", library + "const view = render(<A />); view.container.querySelector('a'); const { container: root } = view; root.getElementById('b'); document.querySelector('c'); const { container } = docker;", []string{"view.container.querySelector('a')", "root.getElementById('b')"}},
    {"render-result-naming-convention", library + "async function t() { const view = render(<A />); const wrapper = await render(<B />); const c = other.render(<C />); }", []string{"wrapper"}},
  } {
    if got := run(row.rule, "", "/virtual/main.tsx", row.source); !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }

  const pattern = `{"testIdPattern":"^{fileName}(__[a-z]+)*$"}`
  for _, row := range []struct {
    fileName, source string
    want             []string
  }{
    {"/virtual/Button.tsx", `const a = <p data-testid="Button__x" />; const b = <p data-testid="Bad" />; const c = <p data-testid={"Bad"} />;`, []string{`data-testid="Bad"`}},
    // The brackets of a route file are no class of characters, and nothing knows
    // the name that takes their place.
    {"/virtual/[id].tsx", `const a = <p data-testid="__x" />; const b = <p data-testid="i__x" />; const c = <p data-testid="[id]__x" />;`, []string{`data-testid="i__x"`, `data-testid="[id]__x"`}},
  } {
    if got := run("consistent-data-testid", pattern, row.fileName, row.source); !reflect.DeepEqual(got, row.want) {
      t.Errorf("consistent-data-testid on %q in %s reports %q, want %q", row.source, row.fileName, got, row.want)
    }
  }
}
