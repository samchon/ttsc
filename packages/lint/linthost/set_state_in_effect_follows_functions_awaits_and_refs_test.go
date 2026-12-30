package linthost

import "testing"

// TestSetStateInEffectFollowsFunctionsAwaitsAndRefs verifies which calls
// `react/set-state-in-effect` takes for a state update that an effect makes before
// it returns.
//
// The rule once knew only a setter called by its own name inside the effect. The
// same update behind a function of the component passed, while one after an
// `await` and one that stores a measured size were reported.
//
//  1. Call a setter through functions, aliases, `useCallback` and `useEffectEvent`,
//     and hand such a function to the effect itself.
//  2. Require silence for a function that the effect declares or only passes on.
//  3. Place an `await` before the setter on every path, and on some paths.
//  4. Store what a ref gave, or set state under a condition that reads one.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rule on parsed components, and the reported texts are compared.
// @evidence contracts/testing.md#independent-expectations The rows follow the source and the fixtures of ValidateNoSetStateInEffects in the React Compiler. The order in which ECMAScript evaluates a statement decides what runs before an await.
// @evidence contracts/testing.md#distinguishing-cases Each reported form stands beside its nearest accepted one: a function of the component beside one of the effect, an await on both branches beside one on a single branch, and a condition on a ref beside another condition inside it.
// @evidence contracts/testing.md#execution-ownership Every row parses one short component in the lint Go process without a Program or a React installation.
func TestSetStateInEffectFollowsFunctionsAwaitsAndRefs(t *testing.T) {
  var rows []unicornRuleRow
  add := func(body string, want ...string) {
    rows = append(rows, unicornRuleRow{
      rule:   "react/set-state-in-effect",
      source: "function C(p) { const [, setA] = useState(0); const r = useRef(null); " + body + " }",
      want:   want,
    })
  }

  add("const f = () => { setA(1); }; const g = () => { f(); }; useEffect(() => { g(); });", "g()")
  add("function f() { setA(1); } useEffect(f); useLayoutEffect(f as any);", "f", "f as any")
  add("const f = useCallback(() => setA(1), []); useEffect(() => { f(); });", "f()")
  add("const f = React.useEffectEvent(() => { setA(1); }); useEffect(() => { f(); });", "f()")
  add("const s = setA; useEffect(() => { s(1); });", "s(1)")
  add("useEffect(useCallback(() => { setA(1); }, []));", "useCallback(() => { setA(1); }, [])")
  add("function f() { g(); setA(1); } function g() { f(); } useEffect(() => { f(); }); useEffect(() => { g(); });", "f()", "g()")
  add("function f() { g(); } function g() { f(); } useEffect(() => { f(); g(); });")

  add("useEffect(() => { const f = () => { setA(1); }; f(); setTimeout(() => f(), 10); });")
  add("const f = () => { setA(1); }; useEffect(() => { on(f); on(() => f()); });")
  add("const f = () => () => { setA(1); }; useEffect(() => { f(); });")
  add("useEffect(setA);")
  add("function* f() { setA(1); } useEffect(() => { f(); });")
  add("let f = () => { setA(1); }; f = p.f; useEffect(() => { f(); });")

  for _, row := range []struct {
    body     string
    reported bool
  }{
    {"await x; setA(1);", false},
    {"setA(1); await x;", true},
    {"setA(await x);", false},
    {"if (p.a) { await x; } setA(1);", true},
    {"if (p.a) { await x; } else { await y; } setA(1);", false},
    {"if (p.a) { await x; setA(1); }", false},
    {"if (await x) setA(1);", false},
    {"if (p.a) return; await x; setA(1);", false},
    {"p.a && (await x); setA(1);", true},
    {"p.a?.(await x); setA(1);", true},
    {"p.a(await x); setA(1);", false},
    {"for (const b of p.c) { await x; } setA(1);", true},
    {"for await (const b of p.c) { setA(1); }", false},
    {"while (p.a) { setA(1); await x; }", true},
    {"do { if (p.a) break; await x; } while (p.b); setA(1);", true},
    {"switch (await x) { case 1: setA(1); }", false},
    {"switch (p.a) { case 1: await x; case 2: setA(1); }", true},
    {"try { await x(); } catch { setA(1); }", true},
    {"try { await x(); setA(1); } finally { y(); }", false},
    {"try { await x(); } catch { return; } setA(1);", false},
    {"try { await x(); } catch {} setA(1);", true},
    {"on(async () => { await x; }); setA(1);", true},
  } {
    var want []string
    if row.reported {
      want = []string{"f()"}
    }
    add("const f = async () => { "+row.body+" }; useEffect(() => { f(); });", want...)
  }

  add("useEffect(() => { setA(r.current.width); });")
  add("useEffect(() => { const { width } = r.current.getBoundingClientRect(); setA(width); });")
  add("useEffect(() => { let b = 0; if (r.current) { b = 1; } setA(b); });")
  add("useEffect(() => { let b = 0; if (p.a) { b = 1; } setA(b); });", "setA(b)")
  add("useEffect(() => { setA(p.nodeRef.current.width); });")
  add("useEffect(() => { setA(p.node.current.width); });", "setA(p.node.current.width)")
  add("useEffect(() => { const b = r.current; r.current = p.a; if (b !== p.a) { setA(1); } });")
  add("useEffect(() => { if (r.current === p.a) return; setA(1); });")
  add("useEffect(() => { if (p.b === p.a) return; setA(1); });", "setA(1)")
  add("useEffect(() => { r.current && setA(1); switch (r.current) { case 1: setA(2); } });")
  add("useEffect(() => { if (r.current) { if (p.a) setA(1); } });", "setA(1)")
  add("useEffect(() => { setA(r.current); setA(1); });")
  add("useEffect(() => { setA(1); setA(r.current); });", "setA(1)")
  add("const f = () => { setA(r.current); }; useEffect(() => { f(); });")

  assertUnicornRuleRows(t, "main.ts", rows)
}
