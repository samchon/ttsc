package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTanstackQueryRulesReadTheHookAndItsOptions verifies the TanStack Query
// rules know a hook by its import and judge its result and its options.
//
// A hook can be renamed or read from a namespace, and a function of the same
// name can come from another module. Each rule then asks about one use of the
// result or one order of the options.
//
//  1. Give each rule the forms it reports beside the correct ones.
//  2. Repeat with a namespace, a renamed import and another module.
//  3. Compare the reported texts, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations The documentation of @tanstack/eslint-plugin-query decides each authored row.
// @evidence contracts/testing.md#distinguishing-cases Each reported hook or option stands beside one of another name, order, module or function.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or an installed library.
func TestTanstackQueryRulesReadTheHookAndItsOptions(t *testing.T) {
  const (
    named = "import { useQuery, useQueries, useMutation, useInfiniteQuery, useSuspenseInfiniteQuery, infiniteQueryOptions, queryOptions, QueryClient, useSuspenseQueries as many } from '@tanstack/react-query'; "
    space = "import * as q from '@tanstack/vue-query'; "
    other = "import { useQuery } from './query'; import * as q from '@tanstack/react-table'; "
  )
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"no-rest-destructuring", named + "const { a, ...b } = useQuery(c); const [{ d, ...e }] = many(f); const { g: { ...h } } = (useInfiniteQuery(i));", []string{"{ a, ...b }", "[{ d, ...e }]", "{ g: { ...h } }"}},
    {"no-rest-destructuring", named + "const a = useQuery(b); const { c, ...d } = (a); f({ ...a });", []string{"{ c, ...d }", "...a"}},
    {"no-rest-destructuring", named + "const { a } = useQuery(b); const [...c] = useQueries(d); const { ...e } = useMutation(f); const { ...g } = run(h); const i = run(j); const { ...k } = i; f({ ...i });", nil},
    {"no-rest-destructuring", space + "const { ...a } = q.useSuspenseQuery(b); const { ...c } = r.useQuery(d);", []string{"{ ...a }"}},
    {"no-rest-destructuring", other + "const { ...a } = useQuery(b); const { ...c } = q.useQuery(d);", nil},

    {"stable-query-client", named + "function App() { new QueryClient(1); } const useB = () => new QueryClient(2); const C = function () { return new QueryClient(3); }; const d = function E() { new QueryClient(4); };", []string{"new QueryClient(1)", "new QueryClient(2)", "new QueryClient(3)", "new QueryClient(4)"}},
    {"stable-query-client", named + "new QueryClient(); function app() { new QueryClient(); } async function App() { new QueryClient(); } const B = async () => new QueryClient(); function C() { const [c] = useState(() => new QueryClient()); } function use() { new QueryClient(); } function D() { new Other(); }", nil},
    {"stable-query-client", space + "const A = () => new q.QueryClient();", []string{"new q.QueryClient()"}},

    {"no-unstable-deps", named + "const a = useQuery(b); const [c] = many(d); const e = useMutation(f); useEffect(g, [a, c]); React.useMemo(g, [e]); useCallback(g, [h, (a)]);", []string{"a", "c", "e", "(a)"}},
    {"no-unstable-deps", named + "const { data } = useQuery(a); const b = useQueries({ combine: c }); const d = run(e); useEffect(f, [data, b, d]); const g = useQuery(h); useEffect(f); useEffect(f, g); useOther(f, [g]); Vue.useMemo(f, [g]); useEffect(f, [g.data]);", nil},
    {"no-unstable-deps", named + "const a = useQuery({ combine: b }); const c = useQueries({ queries: [] }); useEffect(d, [a, c]);", []string{"a", "c"}},

    {"infinite-query-property-order", named + "useInfiniteQuery({ getPreviousPageParam: a, getNextPageParam: b, queryFn: c }); infiniteQueryOptions({ getNextPageParam() {}, queryFn: c }); useSuspenseInfiniteQuery({ getPreviousPageParam: d, queryFn() {} });", []string{"getPreviousPageParam: a", "getNextPageParam: b", "getNextPageParam() {}", "getPreviousPageParam: d"}},
    {"infinite-query-property-order", named + "useInfiniteQuery({ queryFn: a, getPreviousPageParam: b, getNextPageParam: c }); useInfiniteQuery({ getNextPageParam: c }); useQuery({ getNextPageParam: a, queryFn: b }); useInfiniteQuery(a); useInfiniteQuery();", nil},
    {"mutation-property-order", named + "useMutation({ onError: a, onSettled: b, onMutate: c });", []string{"onError: a", "onSettled: b"}},
    {"mutation-property-order", named + "useMutation({ onMutate: a, onError: b, onSettled: c }); useMutation({ onError: a }); useMutation({ onSuccess: a, onMutate: b }); useQuery({ onError: a, onMutate: b }); useMutation(a);", nil},

    {"no-void-query-fn", named + "useQuery({ queryFn: () => {} }); queryOptions({ queryFn: () => undefined }); infiniteQueryOptions({ queryFn: function () { return; } }); a({ queryKey: [], queryFn: () => void b() }); useQuery({ queryFn: () => { f(() => { return 1; }); } }); useQuery({ queryFn: () => { if (a) return undefined; return void b; } });",
      []string{"() => {}", "() => undefined", "function () { return; }", "() => void b()", "() => { f(() => { return 1; }); }", "() => { if (a) return undefined; return void b; }"}},
    {"no-void-query-fn", named + "useQuery({ queryFn: () => 1 }); useQuery({ queryFn: () => { if (a) return; return 1; } }); a({ queryFn: () => {} }); useQuery({ queryFn: a }); useQuery({ queryFn: b() }); useQuery({ select: () => {} });", nil},

    {"prefer-query-options", named + "useQuery({ queryKey: [] }); many({ queryFn: a });", []string{"{ queryKey: [] }", "{ queryFn: a }"}},
    {"prefer-query-options", named + "useQuery({ enabled: a }); useQuery(b); useQuery(); useMutation({ queryKey: [] }); queryOptions({ queryKey: [] });", nil},
  } {
    engine, err := newRuleSnapshotEngine("tanstack-query/"+row.rule, nil)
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
