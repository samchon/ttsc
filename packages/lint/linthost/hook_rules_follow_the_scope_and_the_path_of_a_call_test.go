package linthost

import (
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestHookRulesFollowTheScopeAndThePathOfACall verifies the React and TanStack
// Query rules ask where a name is declared and whether a call always runs.
//
// The rules once guessed both. A list of global names decided what a render can
// change, so `fetch`, a ref or a module constant became a missing dependency. A
// hook in the condition of an `if` counted as conditional, `a && useB()` not.
//
//  1. Compare the dependencies named in the message with those a render changes.
//  2. Compare the reported text of the other rules, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations ECMAScript scoping and the values React documents as stable decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Each stable, foreign or shadowed name stands beside a changing one, and each always evaluated position beside a skipped one.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or a React installation.
func TestHookRulesFollowTheScopeAndThePathOfACall(t *testing.T) {
  run := func(rule, source string) []*Finding {
    t.Helper()
    engine, err := newRuleSnapshotEngine(rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    return engine.Run([]*shimast.SourceFile{parseTSXFile(t, "/virtual/test.tsx", source)}, nil)
  }

  for _, row := range []struct{ source, missing string }{
    {"function C(p) { const [s] = useState(0); useEffect(() => { s; p; }, []); }", `"p", "s"`},
    {"function C() { const r = useRef(0); const [, setS] = useState(0); const [, d] = useReducer(f, 0); useEffect(() => { r.current = 1; setS(1); d(); }, []); }", ""},
    {"import i from 'm'; const L = 1; function g() {} function C() { const k = 'a'; useEffect(() => { L; g(); i; k; fetch(L); window.x; }, []); }", ""},
    {"function C({ setValue, items: [a] }) { useEffect(() => { setValue(a); }, []); }", `"a", "setValue"`},
    {"function C(p) { useEffect(() => { const q = 1; f((z) => p + q + z); }, []); }", `"p"`},
    {"function C(p) { useEffect(() => { f({ p: 1 }, q.p); let t: typeof p; p: for (;;) { break p; } }, []); }", ""},
    {"function C(p) { useEffect(() => { f({ p }); }, []); }", `"p"`},
    {"function C(p) { const f = () => r.current; const r = useRef(0); const g = () => p; function h() { h(); } useEffect(() => { f(); g(); h(); }, []); }", `"g"`},
    {"function C(p) { function a() { b(); p; } function b() { a(); } useEffect(() => { a(); b(); }, []); }", `"a", "b"`},
    {"function C() { function a() { b(); } function b() { a(); } useEffect(() => { a(); b(); }, []); }", ""},
    {"function C() { const [a, b] = useTransition(); const [c, d] = useActionState(f, 0); const e = useEffectEvent(() => {}); useEffect(() => { a; b(); c; d(); e(); }, []); }", `"a", "c"`},
    {"function C(p) { const { current } = useRef(p); useEffect(() => { current; }, []); }", `"current"`},
    {"function C() { const run = useCallback(() => run(), []); }", ""},
    {"function make(o) { return function C() { useEffect(() => { o; }, []); }; }", ""},
    {"function C(p) { useEffect((p) => { p; { let p = 1; p; } }, []); }", ""},
    {"function C(p, q) { useEffect(() => { p.a; q; }, [p!.a, (q)]); }", ""},
    {"function C() { let n = 1; const x = /a/; useEffect(() => { n; x; }, []); }", `"n", "x"`},
    {"function C(p) { const T = p.t; const div = p.d; return useMemo(() => <T><div /></T>, []); }", `"T"`},
    {"useEffect(() => { a; }, []);", ""},
    {"function C(p) { const x = f(); useEffect(() => { x; }, []); }", `"x"`},
    {"function C(p) { useEffect(() => { p; }, p.deps); useEffect(p.run, []); }", ""},
    // An entry covers its own member and what lies below it.
    {"function C(p) { useEffect(() => { p.a; p.b; }, [p.a]); }", `"p.b"`},
    {"function C(p) { useEffect(() => { p.a.b; p?.c!.d; p['e']; p.r.current; }, [p.a, p.c.d, p.e, p.r]); }", ""},
    {"function C(p) { useEffect(() => { p.a; }, [p.a.b]); }", `"p.a"`},
    {"function C(p) { useEffect(() => { p.b; f(p); p.c; }, [p.a]); }", `"p"`},
    {"function C(p) { useEffect(() => { p.b.c; p.b; p.ab; }, [p.a]); }", `"p.ab", "p.b"`},
    {"function C(p) { useEffect(() => { p.run(); }, [p.run]); useEffect(() => { p.run(); }, [p]); }", ""},
    {"function C(p) { useEffect(() => { p.run(); }, [p.a]); }", `"p"`},
    {"function C(p) { useEffect(() => { const { a, b: c } = p; }, [p.a, p.b]); }", ""},
    {"function C(p) { useEffect(() => { const { a, b: c } = p; }, [p.a]); }", `"p.b"`},
    {"function C(p) { useEffect(() => { const { a, ...c } = p; }, [p.a]); }", `"p"`},
    {"function C(p, i) { useEffect(() => { p[i]; p.a; }, [p[i]]); }", ""},
    {"function C(p, i) { useEffect(() => { p[i]; }, [p.a, i]); }", `"p"`},
    // A key that only the running code knows stands for every member.
    {"function C(p, i) { useEffect(() => { p.a; i; }, [f(), f().a, p[i].b]); }", ""},
    {"function C(p) { useEffect(() => { const {} = p; }, []); }", `"p"`},
    // A read of `current` depends on its object, which may be a ref. An entry
    // that lists it covers that member alone.
    {"function C(p) { useEffect(() => { p.current; p.size; }, [p.current]); }", `"p.size"`},
    {"function C(p) { useEffect(() => { p.a.current.b; p.a.size; }, [p.a.current]); }", `"p.a.size"`},
    {"function C(p) { useEffect(() => { p.current.a; p.current.run(); const { current } = p; const { b } = p.current; }, [p.current]); }", ""},
    {"function C(p) { useEffect(() => { p.current.a; p.current.run(); }, [p.size]); }", `"p"`},
    {"function C(p) { useEffect(() => { const { current, a } = p; }, []); }", `"p"`},
  } {
    var got, want []string
    for _, finding := range run("react/exhaustive-deps", row.source) {
      got = append(got, finding.Message)
    }
    if row.missing != "" {
      want = []string{"React Hook has missing dependencies: " + row.missing + "."}
    }
    if !reflect.DeepEqual(got, want) {
      t.Errorf("react/exhaustive-deps on %q says %q, want %q", row.source, got, want)
    }
  }

  query := "import { useQuery } from '@tanstack/react-query'; "
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"tanstack-query/exhaustive-deps", query + "const L = 1; function C(id) { useQuery({ queryKey: ['a'], queryFn: ({ signal }) => fetch(L, { signal, headers: { id: 1 } }).then((r) => r.json()) }); }", nil},
    {"tanstack-query/exhaustive-deps", query + "function C(b, a) { useQuery({ queryKey: [], queryFn: () => f(b, a, b) }); }", []string{"b", "a"}},
    {"tanstack-query/exhaustive-deps", query + "function C(o, id) { useQuery({ queryKey: [o.id], queryFn: () => f(o, { id }) }); }", []string{"o", "id"}},
    {"tanstack-query/exhaustive-deps", query + "function C(o) { useQuery({ queryKey: [o.a], queryFn: () => { const { a, b } = o; return f(a, b); } }); }", []string{"o"}},
    {"tanstack-query/exhaustive-deps", query + "function C(o) { useQuery({ queryKey: [o.id], queryFn: function g(o) { return g(o); } }); }", nil},

    {"react/rules-of-hooks", "function C() { if (useA()) {} useB() ? 1 : 2; switch (useC()) {} for (let i = useD(); ; ) {} for (const x of useE()) {} useF() && a; useG()?.b; }", nil},
    {"react/rules-of-hooks", "function C() { if (a) useA(); a ? useB() : 1; a && useC(); a || useD(); a ?? useE(); b ??= useF(); const { c = useG() } = d; a?.b(useH()); while (useI()) {} for (; useJ(); ) {} }", []string{"useA()", "useB()", "useC()", "useD()", "useE()", "useF()", "useG()", "useH()", "useI()", "useJ()"}},
    {"react/rules-of-hooks", "function C() { switch (a) { case 1: useA(); default: useB(); } do { useC(); } while (a); for (const x of a) { useD(); } for (const x in a) { useE(); } try {} catch { useF(); } }", []string{"useA()", "useB()", "useC()", "useD()", "useE()", "useF()"}},
    {"react/rules-of-hooks", "function C() { for (const x of a) { if (x) return; } useA(); }", []string{"useA()"}},
    {"react/rules-of-hooks", "function C() { try { return f(); } catch {} useA(); }", []string{"useA()"}},
    {"react/rules-of-hooks", "function C() { switch (a) { case 1: return; } useA(); }", []string{"useA()"}},
    {"react/rules-of-hooks", "function C() { const o = { a() { return 1; }, get b() { return 2; } }; class D { c() { return 3; } } f(() => { return 4; }); useA(); return 5; }", nil},
    {"react/rules-of-hooks", "const c = memo(() => { useA(); return null; }); React.forwardRef(function (p, r) { useB(); return null; });", nil},
    // Upstream reports a callback without a name only inside a component or Hook.
    {"react/rules-of-hooks", "function C() { f(() => { useA(); }); memo(a, () => { useB(); }); }", []string{"useA()", "useB()"}},
    {"react/rules-of-hooks", "f(() => { useA(); }); renderHook(() => useB()); it('a', () => { render(<C />); renderHook(() => useC()); });", nil},
    {"react/rules-of-hooks", "f(function a() { useA(); }); const b = () => { useB(); }; useC();", []string{"useA()", "useB()", "useC()"}},
    {"react/rules-of-hooks", "function C() { return a.map((b) => { useA(); return <li />; }); }", []string{"useA()"}},
    {"react/rules-of-hooks", "const C = observer(() => { useA(); if (a) useB(); return <i />; });", []string{"useB()"}},
    {"react/rules-of-hooks", "const o = { useA() { return useB(); }, 'useC': () => useD(), e() { useF(); } };", []string{"useF()"}},
    {"react/rules-of-hooks", "class A { b() { useA(); } constructor() { useB(); } get c() { return useC(); } d = () => useD(); render() { useE(); return <i />; } }", []string{"useA()", "useB()", "useC()", "useD()", "useE()"}},
    {"react/rules-of-hooks", "const useA = ((a) => useB(a)) as UseA; UI.useC = () => useD(0); function f({ useE = () => useF() }) {} UI.c = () => useG();", []string{"useG()"}},
    {"react/rules-of-hooks", "function setup(app) { app.useGlobalPipes(a); React.useState(0); useState(0); }", []string{"React.useState(0)", "useState(0)"}},

    // A function that is no callback and returns an element is a component.
    {"react/component-hook-factories", "function C() { const row = () => { useA(); return <li />; }; return a.map((b) => { useB(); return <li />; }); }", []string{"() => { useA(); return <li />; }"}},

    // A method does not run while the component around it renders.
    {"react/set-state-in-render", "function C() { const [, setA] = useState(0); const o = { reset() { setA(0); } }; setA(1); }", []string{"setA(1)"}},
    {"react/refs", "function C() { const r = useRef(null); useImperativeHandle(ref, () => ({ focus() { r.current.focus(); } })); const o = { get a() { return r.current; } }; r.current; }", []string{"r.current"}},
    {"react/immutability", "function C(p) { return a.map((b) => { b.c = 1; p.d = 2; return <li />; }); } class D { e(f) { f.g = 3; return <li />; } }", []string{"p.d = 2"}},

    {"react/set-state-in-render", "function C() { const [, setA] = useState(0); const [b, setB] = useReducer(f, 0); setA(1); setB(2); }", []string{"setA(1)", "setB(2)"}},
    {"react/set-state-in-render", "function C() { const [run] = useState(f); const [{ a, b }] = useState(g); run(1); b(2); }", nil},
    {"react/set-state-in-render", "function C(v) { const [p, setP] = useState(v); if (p !== v) setP(v); p && setP(1); if (v) return; setP(2); }", nil},
    {"react/set-state-in-render", "function C() { const [, setA] = useState(0); f((setA) => setA(1)); { const setA = g; setA(3); } setA!(4); }", []string{"setA!(4)"}},
    {"react/set-state-in-effect", "function C() { const [, setA] = useState(0); useEffect(() => { if (a) setA(1); f(() => setA(2)); { const setA = h; setA(3); } }); useMemo(() => { setA(4); }); }", []string{"setA(1)"}},
    {"react/immutability", "function C({ a, b: { c }, ...d }) { a.x = 1; c.x = 2; d.e.x = 3; b.x = 4; [1].map((a) => { a.x = 5; }); }", []string{"a.x = 1", "c.x = 2", "d.e.x = 3"}},
    {"react/immutability", "function useA(ref) { ref.current = 1; } function C({ inputRef, ...p }) { inputRef.current.x = 1; p.aRef.current = 2; p.current = 3; p.ref = 4; p['bRef'].current = 5; }", []string{"p.current = 3", "p.ref = 4"}},
    {"react/refs", "function C() { const r = useRef(null), s = useRef(null); if (r.current === null) r.current = f(); if (null != s.current) {} else { s.current = 1; } }", nil},
    {"react/refs", "function C() { const r = useRef(null), s = useRef(null); if (r.current == undefined) { r.current = 1; (r.current) = 2; s.current = 3; r.current.x = 4; r.current += 5; } }", []string{"r.current", "s.current", "r.current", "r.current"}},
    {"react/refs", "function C() { const r = useRef(null); if (!r.current) r.current = 1; if (r.current === 0) {} if (r.current === null && a) {} const e = r.current === null; while (r.current === null) {} if (-r.current) r.current = 2; }", []string{"r.current", "r.current", "r.current", "r.current", "r.current", "r.current", "r.current"}},
    {"react/refs", "function C(a) { const r = useRef(null); if (a) r.current = 1; }", []string{"r.current"}},
    {"react/immutability", "function C(p) { f().x = 1; this.x = 2; p = 3; }", nil},
    {"react/immutability", "function C(p) { const [{ x }, setX] = useState(f); const s = useState(g); x.y = 1; s.a = 2; p.b++; --p.c; setX.d = 3; }", []string{"x.y = 1", "s.a = 2", "p.b++", "--p.c"}},
    // A loop and a pattern write too. The compiler of upstream gives up at a
    // logical assignment, `for await` and a target behind a type assertion.
    {"react/immutability", "function C(p) { for (p.a of b) {} for (p.b in b) {} [p.c, , [p.d], ...p.e] = b; ({ k: p.f, l: p.g = 1, m: [p.h] } = b); for ([p.i = 1] of b) {} }", []string{"p.a", "p.b", "p.c", "p.d", "p.e", "p.f", "p.g", "p.h", "p.i"}},
    {"react/immutability", "function C(p) { (p as any).a = 1; (p.b) = 2; p.c += 3; }", []string{"(p as any).a = 1", "(p.b) = 2", "p.c += 3"}},
    {"react/immutability", "async function C(p) { p.a ||= 1; p.b &&= 1; p.c ??= 1; (p.d as any) = 1; p.e! = 1; p.f!++; [p.g as any] = b; for await (p.h of b) {} }", nil},
    {"react/immutability", "function C(p) { ({ [k]: p.a, [k]: [p.b], ...p.d } = b); ([p.g] as any) = b; [q.a, { [p.c]: c }, d = p.d] = b; for (const x of p.e) {} for (q[p.f] of b) {} }", nil},
    {"react/refs", "function C() { const r = useRef(0); (r as any).current; r!.current = 1; f(() => r.current); q.current; }", []string{"(r as any).current", "r!.current"}},
    {"react/use-memo", "function C() { useMemo(() => { f({ a() { return 1; } }); }, []); useMemo(() => { return 1; }, []); useMemo(() => 1, []); useMemo(f, []); }", []string{"() => { f({ a() { return 1; } }); }"}},
  } {
    var got []string
    for _, finding := range run(row.rule, row.source) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }

  for _, row := range []struct {
    key, reads string
    missing    []string
  }{
    // An entry covers its own member and what lies below it.
    {"o.id", "o.id, o.id.x, o.name, o.name", []string{"o.name"}},
    {"o.id", "o.a, o, o.b", []string{"o"}},
    {"o", "o.a, o", nil},
    {"o.page.current, `${o.a}`, o.list.join()", "o.page.current, o.page.size, o.a, o.list", []string{"o.page.size"}},
    // A key holds no code, but what the code is given belongs in it.
    {"", "o.load(1), o.a.get().b, new o(), 1 instanceof o, run(1)", nil},
    {"", "new A(o.a), o.b instanceof A, run(o.c)", []string{"o.a", "o.b", "o.c"}},
  } {
    source := query + "function C(o, run) { useQuery({ queryKey: [" + row.key + "], queryFn: () => f(" + row.reads + ") }); }"
    var got, want []string
    for _, finding := range run("tanstack-query/exhaustive-deps", source) {
      got = append(got, finding.Message)
    }
    for _, name := range row.missing {
      want = append(want, "TanStack Query queryKey is missing dependency `"+name+"` used by queryFn.")
    }
    if !reflect.DeepEqual(got, want) {
      t.Errorf("the key [%s] with the reads %s gives %q, want %q", row.key, row.reads, got, want)
    }
  }

  repeated := query + "function C(b) { useQuery({ queryKey: [], queryFn: () => f(b, b) }); }"
  if findings := run("tanstack-query/exhaustive-deps", repeated); len(findings) != 1 || findings[0].Pos != strings.Index(repeated, "b, b") {
    t.Errorf("a dependency read twice has the findings %v, want its first read", findings)
  }
}
