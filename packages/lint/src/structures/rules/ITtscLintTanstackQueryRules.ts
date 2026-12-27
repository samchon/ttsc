import type { TtscLintRuleSetting } from "../TtscLintRuleSetting";

/**
 * TanStack Query rules from `@tanstack/eslint-plugin-query`.
 *
 * Static policies for query hooks, query-options factories, and client
 * creation. `no-rest-destructuring` and `no-void-query-fn` read types; the
 * other rules read imports and syntax alone. No check executes TanStack Query.
 *
 * A hook or `QueryClient` counts when it is imported from a package named
 * `@tanstack/*-query`. Unlike upstream, one imported under another name or read
 * from a namespace counts too, because it is the same function.
 *
 * @reference https://github.com/TanStack/query/tree/main/packages/eslint-plugin-query
 *
 * @evidence contracts/common.md#principled-implementation Explicit optional tanstack-query identifiers accept the shared severity forms, representing independent source policies without admitting undeclared option objects.
 * @evidence contracts/common.md#clear-and-simple-design The family groups query-key, callback-order and client-lifetime policies while rule execution stays with the native implementation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported query-policy keys form the public vocabulary; the type adds no cache patch, consumer exemption or measurement-only setting.
 * @evidence contracts/common.md#meaningful-documentation Native comments explain dependency tracking, inference order and stable client identity; separate family prose and spaced members follow documentation guidance.
 */
export interface ITtscLintTanstackQueryRules {
  /**
   * Require the `queryKey` array of every object with a `queryFn` to include
   * the free lexical names of that function. The function may be a method or a
   * branch of a condition, and the key a constant. A member in the key covers
   * itself and what lies below it. Parameters, local declarations, names of the
   * module and the object or function of a call are excluded.
   *
   * @reference https://tanstack.com/query/latest/docs/eslint/exhaustive-deps
   */
  "tanstack-query/exhaustive-deps"?: TtscLintRuleSetting;

  /**
   * Require `queryFn` before either page-param callback in recognized infinite
   * query calls and `infiniteQueryOptions`. The check does not order
   * `getPreviousPageParam` relative to `getNextPageParam` or inspect inferred
   * page-param types.
   *
   * @reference https://tanstack.com/query/latest/docs/eslint/infinite-query-property-order
   */
  "tanstack-query/infinite-query-property-order"?: TtscLintRuleSetting;

  /**
   * Require `useMutation` callbacks to declare `onMutate` before `onError` and
   * `onSettled`.
   *
   * This is a property-order policy; it does not inspect the inferred callback
   * context type.
   *
   * @reference https://tanstack.com/query/latest/docs/eslint/mutation-property-order
   */
  "tanstack-query/mutation-property-order"?: TtscLintRuleSetting;

  /**
   * Reject rest destructuring and spreads of query-hook results, directly or
   * through a variable. The result of another function counts when its declared
   * type is one of the library's query results. A rest inside the pattern of
   * one member is accepted, and so are mutation results.
   *
   * @reference https://tanstack.com/query/latest/docs/eslint/no-rest-destructuring
   */
  "tanstack-query/no-rest-destructuring"?: TtscLintRuleSetting;

  /**
   * Reject passing entire TanStack Query hook results into React dependency
   * arrays.
   *
   * The check tracks recognized result variables in direct dependency arrays of
   * `useEffect`, `useMemo`, and `useCallback` calls. A custom hook of the same
   * file whose only return is a query-hook call counts as that hook. Combined
   * `useQueries` results are exempt; render identity is not measured.
   *
   * @reference https://tanstack.com/query/latest/docs/eslint/no-unstable-deps
   */
  "tanstack-query/no-unstable-deps"?: TtscLintRuleSetting;

  /**
   * Reject a `queryFn` whose return type, once awaited, is or includes `void`
   * or `undefined`, so one path without a value is enough.
   *
   * Upstream reads every file. This rule reads only the files that import
   * TanStack Query, because RTK Query has an option of the same name.
   *
   * @reference https://tanstack.com/query/latest/docs/eslint/no-void-query-fn
   */
  "tanstack-query/no-void-query-fn"?: TtscLintRuleSetting;

  /**
   * Prefer wrapping query options in the `queryOptions()` helper over inline `{
   * queryKey, queryFn }` literals.
   *
   * Objects with a `queryKey` or `queryFn` are reported where a query hook, the
   * `queries` of `useQueries`, or a fetching method of a query client takes
   * them. The other client methods and `useIsFetching` are reported for a key
   * written as an array. The check does not compare keys across calls.
   *
   * A variable stands for a client unless the file writes to it again. Upstream
   * reads its first value even then, although it may hold another object.
   *
   * @reference https://tanstack.com/query/latest/docs/eslint/prefer-query-options
   */
  "tanstack-query/prefer-query-options"?: TtscLintRuleSetting;

  /**
   * Reject `new QueryClient` of `@tanstack/react-query` where the nearest
   * function is non-async and has an uppercase-leading or `use`-prefixed name.
   * Async and anonymous callback boundaries are exempt; render lifetime is not
   * measured.
   *
   * @reference https://tanstack.com/query/latest/docs/eslint/stable-query-client
   */
  "tanstack-query/stable-query-client"?: TtscLintRuleSetting;
}
