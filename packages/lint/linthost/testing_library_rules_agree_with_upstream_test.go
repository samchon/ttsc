package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTestingLibraryRulesAgreeWithUpstream verifies eight Testing Library rules
// report the code that eslint-plugin-testing-library documents as incorrect, and
// pass the code that it documents as correct.
//
// They reported an awaited query as a promise, the bare `container`, every event
// of `fireEvent` and assertions on different values. They missed the promise that
// a variable holds, an empty `act`, `afterEach(cleanup)` and `element.click()`.
//
//  1. Give each rule the incorrect forms of its upstream document.
//  2. Give it the correct forms beside them.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations The documents and the sources of eslint-plugin-testing-library decide every authored row.
// @evidence contracts/testing.md#distinguishing-cases Each rule has reported forms beside passed ones that differ in one await, event, method, value or statement.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program, a DOM or an installed library.
func TestTestingLibraryRulesAgreeWithUpstream(t *testing.T) {
  const library = "import * as rtl from '@testing-library/react'; import { render, screen, within, act, cleanup, createEvent, fireEvent, prettyFormat, waitFor } from '@testing-library/react'; import userEvent from '@testing-library/user-event'; "
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"no-promise-in-fire-event", "fireEvent.click(screen.findByText('a')); fireEvent.click(new Promise(b)); fireEvent.click(Promise.resolve(c)); const d = screen.findByText('d'); fireEvent.click(d); fireEvent(screen.findByText('e'), f);", []string{
      "fireEvent.click(screen.findByText('a'))", "fireEvent.click(new Promise(b))", "fireEvent.click(Promise.resolve(c))", "fireEvent.click(d)", "fireEvent(screen.findByText('e'), f)",
    }},
    {"no-promise-in-fire-event", "async function t() { fireEvent.click(await screen.findByText('a')); const b = await screen.findByText('b'); fireEvent.click(b); fireEvent.click(screen.getByText('c')); fireEvent.click(d, { e: screen.findByText('e') }); } function u(Promise) { fireEvent.click(new Promise(a)); fireEvent.click(); }", nil},

    {"prefer-user-event", "fireEvent.click(a); fireEvent.pointerUp(a); fireEvent(a, createEvent.click(a)); fireEvent(a, createEvent('keyDown', a)); const b = createEvent.paste(a); fireEvent(a, b);", []string{
      "fireEvent.click(a)", "fireEvent.pointerUp(a)", "fireEvent(a, createEvent.click(a))", "fireEvent(a, createEvent('keyDown', a))", "fireEvent(a, b)",
    }},
    // userEvent has no method that scrolls, loads or sends an event of the test.
    {"prefer-user-event", "fireEvent.scroll(a); fireEvent.load(a); fireEvent(a, new MouseEvent('click')); fireEvent(a, b); fireEvent(a); fireEvent(a, createEvent.scroll(a)); fireEvent(a, createEvent('load', a)); fireEvent(a, createEvent());", nil},

    {"no-container", "const { container } = render(<A />); container.querySelector('a'); container.matches('b'); container.firstChild.click(); const { container: { closest } } = render(<B />); closest('c');", []string{
      "container.querySelector('a')", "container.matches('b')", "container.firstChild.click()", "closest('c')",
    }},
    {"no-container", "const { container } = render(<A />); expect(container.firstChild).toMatchSnapshot(); expect(container).toBeEmptyDOMElement(); within(container).getByText('a'); const view = render(<B />); view.rerender(<C />);", nil},

    {"no-wait-for-multiple-assertions", "waitFor(() => { expect(a).toBe(1); expect(b).toBe(1); expect(a).not.toBe(2); expect(a).toBe(3); }); waitFor(async function () { await expect(c).resolves.toBe(1); await expect(c).resolves.toBe(2); });", []string{
      "expect(a).not.toBe(2)", "expect(a).toBe(3)", "expect(c).resolves.toBe(2)",
    }},
    {"no-wait-for-multiple-assertions", "waitFor(() => { expect(a).toBe(1); expect(b).toBe(1); fireEvent.click(a); }); waitFor(() => expect(a).toBe(1)); waitFor(() => { f(a); f(a); expect().toBe(1); expect().toBe(2); }); expect(a).toBe(1);", nil},

    {"no-unnecessary-act", "async function t() { act(() => {}); await rtl.act(async () => {}); act(() => screen.getByText('a')); await act(async () => { await screen.findByText('b'); store.set(1); }); await act(async () => waitFor(c)); act(function () { return screen.getByText('d'); }); }", []string{
      "act", "rtl.act", "act", "act", "act", "act",
    }},
    {"no-unnecessary-act", "act(() => { store.set(1); }); act(() => { const a = screen.getByText('a'); store.set(a); }); act(update); act(() => { return; });", nil},

    {"no-manual-cleanup", "afterEach(cleanup); afterEach(rtl.cleanup); afterEach(() => { cleanup(); }); const a = cleanup; a();", []string{
      "cleanup", "rtl.cleanup", "cleanup()", "a()",
    }},
    {"no-manual-cleanup", "server.cleanup(); afterEach(server.cleanup); function t(cleanup) { afterEach(cleanup); } const b = { cleanup: 1 };", nil},

    {"no-debugging-utils", "prettyFormat(a); rtl.prettyFormat(a); other.prettyFormat(a);", []string{"prettyFormat(a)", "rtl.prettyFormat(a)"}},

    {"no-node-access", "screen.getByText('a').click(); const b = screen.getByText('b'); b.submit(); b.childElementCount; b.getElementsByClassName('c'); b.getElementsByTagName('d'); b.getElementsByTagNameNS('e', 'f');", []string{
      "screen.getByText('a').click", "b.submit", "b.childElementCount", "b.getElementsByClassName", "b.getElementsByTagName", "b.getElementsByTagNameNS",
    }},
    // focus() and blur() are the recommended way to move the focus.
    {"no-node-access", "const a = screen.getByText('a'); a.focus(); a.blur(); a.click; a.textContent; userEvent.click(a); fireEvent.select(a); form.submit();", nil},
  } {
    source := library + row.source
    engine, err := newRuleSnapshotEngine("testing-library/"+row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, "/virtual/main.tsx", source)}, nil) {
      got = append(got, source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("testing-library/%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
