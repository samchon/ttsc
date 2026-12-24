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
    named = "import { useQuery, useQueries, useMutation, useInfiniteQuery, useSuspenseInfiniteQuery, infiniteQueryOptions, queryOptions, QueryClient, usePrefetchQuery, useIsFetching, useQueryClient, useSuspenseQueries as many } from '@tanstack/react-query'; "
    space = "import * as q from '@tanstack/vue-query'; "
    other = "import { useQuery } from './query'; import * as q from '@tanstack/react-table'; "
  )
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"no-rest-destructuring", named + "const { a, ...b } = useQuery(c); const [{ d, ...e }, f] = many(g);", []string{"{ a, ...b }", "{ d, ...e }"}},
    {"no-rest-destructuring", named + "const a = useQuery(b); const { c, ...d } = (a); f({ ...a }); [...a];", []string{"{ c, ...d }", "...a", "...a"}},
    {"no-rest-destructuring", named + "const { a } = useQuery(b); const [...c] = useQueries(d); const { ...e } = useMutation(f); const { ...g } = run(h); const i = run(j); const { ...k } = i; f({ ...i });", nil},
    // A rest inside the pattern of one member leaves the result itself alone.
    {"no-rest-destructuring", named + "const { l: { ...m } } = useInfiniteQuery(n); const { ...o } = useQueries(p);", nil},
    // The page of the family counts a renamed hook and one read from a namespace
    // against upstream: they are the same functions.
    {"no-rest-destructuring", space + "const { ...a } = q.useSuspenseQuery(b); const { ...c } = r.useQuery(d);", []string{"{ ...a }"}},
    {"no-rest-destructuring", other + "const { ...a } = useQuery(b); const { ...c } = q.useQuery(d);", nil},
    {"no-rest-destructuring", "import { useQuery } from '@tanstack/react-query-devtools'; const { ...a } = useQuery(b);", nil},

    {"stable-query-client", named + "function App() { new QueryClient(1); } const useB = () => new QueryClient(2); const C = function () { return new QueryClient(3); }; function use() { new QueryClient(4); }", []string{"new QueryClient(1)", "new QueryClient(2)", "new QueryClient(3)", "new QueryClient(4)"}},
    {"stable-query-client", named + "new QueryClient(); function app() { new QueryClient(); } async function App() { new QueryClient(); } const B = async () => new QueryClient(); function C() { const [c] = useState(() => new QueryClient()); } const d = function E() { new QueryClient(); }; function D() { new Other(); }", nil},
    // Only React calls the function of a component again.
    {"stable-query-client", space + "const A = () => new q.QueryClient();", nil},
    {"stable-query-client", "import * as q from '@tanstack/react-query'; const A = () => new q.QueryClient();", []string{"new q.QueryClient()"}},

    {"no-unstable-deps", named + "const a = useQuery(b); const [c] = many(d); const e = useMutation(f); useEffect(g, [a, c]); React.useMemo(g, [e]); useCallback(g, [h, (a)]);", []string{"a", "c", "e", "(a)"}},
    {"no-unstable-deps", named + "const { data } = useQuery(a); const b = useQueries({ combine: c }); const d = run(e); useEffect(f, [data, b, d]); const g = useQuery(h); useEffect(f); useEffect(f, g); useOther(f, [g]); Vue.useMemo(f, [g]); useEffect(f, [g.data]);", nil},
    {"no-unstable-deps", named + "const a = useQuery({ combine: b }); const c = useQueries({ queries: [] }); useEffect(d, [a, c]);", []string{"a", "c"}},
    {"no-unstable-deps", named + "import R, { useMemo as m } from 'react'; const a = useA(); const b = useB(); function useA() { return useQuery(c); } const useB = () => useMutation(c); m(d, [a]); R.useEffect(d, [b]);", []string{"a", "b"}},
    {"no-unstable-deps", named + "const a = useA(); const b = getB(); const c = useC(); function useA() { return useQuery(d).data; } const getB = () => useQuery(d); function useC() { if (d) { return useQuery(d); } } useEffect(e, [a, b, c]);", nil},

    // A name of one component says nothing about the same name in another.
    {"no-unstable-deps", named + "function A() { const result = useQuery(b); useEffect(c, [result]); } function D() { const result = run(e); useEffect(c, [(result)]); }", []string{"result"}},
    {"no-rest-destructuring", named + "function a(useQuery) { const { ...b } = useQuery(c); }", nil},

    {"exhaustive-deps", named + "function C(id) { useQuery({ queryKey: ['a'] as const, queryFn: () => f(id) }); useQuery({ queryKey: [], queryFn() { return f((id)); } }); client.prefetchQuery({ queryKey: [], queryFn: a ? () => f(id) : skipToken }); many({ queries: [{ queryKey: [id], queryFn: () => f(id) }, { queryKey: [], queryFn: () => f(id) }] }); }", []string{"id", "id", "id", "id"}},
    {"exhaustive-deps", named + "function C(id) { const key = ['a', id] as const; client.fetchQuery({ queryKey: key, queryFn: () => f(id) }); useQuery({ queryKey: [id], queryFn: id ? () => f(id) : skipToken }); run({ key: [], queryFn: () => f(id) }); }", nil},

    {"infinite-query-property-order", named + "useInfiniteQuery({ getPreviousPageParam: a, getNextPageParam: b, queryFn: c }); infiniteQueryOptions({ getNextPageParam() {}, queryFn: c }); useSuspenseInfiniteQuery({ getPreviousPageParam: d, queryFn() {} });", []string{"getPreviousPageParam: a", "getNextPageParam: b", "getNextPageParam() {}", "getPreviousPageParam: d"}},
    {"infinite-query-property-order", named + "useInfiniteQuery({ queryFn: a, getPreviousPageParam: b, getNextPageParam: c }); useInfiniteQuery({ getNextPageParam: c }); useQuery({ getNextPageParam: a, queryFn: b }); useInfiniteQuery(a); useInfiniteQuery();", nil},
    {"mutation-property-order", named + "useMutation({ onError: a, onSettled: b, onMutate: c });", []string{"onError: a", "onSettled: b"}},
    {"mutation-property-order", named + "useMutation({ onMutate: a, onError: b, onSettled: c }); useMutation({ onError: a }); useMutation({ onSuccess: a, onMutate: b }); useQuery({ onError: a, onMutate: b }); useMutation(a);", nil},

    {"prefer-query-options", named + "useQuery({ queryKey: [] }); usePrefetchQuery({ queryFn: a }); many({ queries: [{ queryFn: b }, c] });", []string{"{ queryKey: [] }", "{ queryFn: a }", "{ queryFn: b }"}},
    {"prefer-query-options", named + "useQueries({ queries: a.map((b) => ({ queryKey: [b] })) }); useQueries({ queries: a.map((b) => { return b ? { queryKey: [1] } : b && { queryFn: c }; }) });", []string{"{ queryKey: [b] }", "{ queryKey: [1] }", "{ queryFn: c }"}},
    {"prefer-query-options", named + "const a = useQueryClient(); const b = a; b.fetchQuery({ queryKey: [1] }); new QueryClient().setQueryData([2] as const, c); a.invalidateQueries({ queryKey: [3] }); useIsFetching({ queryKey: [4] });", []string{"{ queryKey: [1] }", "[2] as const", "{ queryKey: [3] }", "{ queryKey: [4] }"}},
    // The page of the rule leaves a client alone that the file writes again.
    {"prefer-query-options", named + "useQueries({ queries: [({ queryKey: [1] })] }); let a = useQueryClient(); a.fetchQuery({ queryKey: [2] }); let b = useQueryClient(); b = c; b.fetchQuery({ queryKey: [3] });", []string{"{ queryKey: [1] }", "{ queryKey: [2] }"}},
    {"prefer-query-options", named + "useQuery({ enabled: a }); useQuery(b); useQuery(); useMutation({ queryKey: [] }); queryOptions({ queryKey: [] }); many({ queryFn: a });", nil},
    {"prefer-query-options", named + "const a = useQueryClient(); a.getQueryData(b.queryKey); a.invalidateQueries({ queryKey: b.queryKey }); a.clear({ queryKey: [] }); c.getQueryData([]); { const a = c; a.getQueryData([]); }", nil},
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
