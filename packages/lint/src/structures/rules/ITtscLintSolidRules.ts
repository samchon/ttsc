import type { TtscLintRuleSetting } from "../TtscLintRuleSetting";

/**
 * Solid TSX rules from `eslint-plugin-solid`.
 *
 * Solid components compile to fine-grained reactivity, so patterns that look
 * correct in React (destructuring props, calling `useEffect`-style hooks with
 * array deps) silently break reactivity in Solid. This family captures the
 * common Solid-only pitfalls.
 *
 * The rules judge only a file that imports from `solid-js`, `@solidjs/web` or
 * `@solidjs/signals`, because other JSX frameworks read the same props in
 * another way. They read neither the options of upstream nor its
 * `settings.solid`, and behave as upstream does without them, but for the
 * differences each rule states.
 *
 * Where a rule reads a value, it looks through parentheses, type assertions and
 * the variables that nothing writes to again, and joins strings. Unlike
 * upstream, it evaluates no call, member, condition or other arithmetic, so
 * such a value is unknown. Only `imports` and `no-react-specific-props` offer a
 * fix.
 *
 * @reference https://github.com/solidjs-community/eslint-plugin-solid
 *
 * @evidence contracts/common.md#principled-implementation Optional solid identifiers use severity-only settings because this native family exposes no rule options decoder; its public shape does not promise upstream option objects.
 * @evidence contracts/common.md#clear-and-simple-design The map groups Solid reactivity and JSX policies while keeping native rule execution outside the configuration representation and sharing severity construction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported Solid rule identifiers remain explicit entries; unsupported upstream options are not admitted through a catch-all payload or consumer-specific exception.
 * @evidence contracts/common.md#meaningful-documentation Native member comments distinguish the current native checks from upstream configurable behavior and explain Solid-specific concerns; paragraphs and member spacing follow documentation guidance.
 */
export interface ITtscLintSolidRules {
  /**
   * Report every return of a component but the one that ends it, and a
   * condition in that last return. A component runs once, so a return that
   * depends on a condition never changes.
   *
   * A component is a function that holds JSX, unless its name starts in
   * lowercase, it stands in a JSX container, or it is passed to a call whose
   * name does not start in uppercase.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/components-return-once.md
   */
  "solid/components-return-once"?: TtscLintRuleSetting;

  /**
   * Report an event handler of a DOM element whose name is not the one Solid
   * uses, such as `onclick` or `onDoubleClick`, and one whose value is a
   * string, a number or missing, which Solid renders as an attribute. Name such
   * an attribute `attr:onclick`.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/event-handlers.md
   */
  "solid/event-handlers"?: TtscLintRuleSetting;

  /**
   * Route recognized named Solid exports to the correct entry point
   * (`solid-js`, `solid-js/web`, or `solid-js/store`) and relocate a misrouted
   * one to where it belongs, joining an existing import from that entry when
   * the file already has one. The diagnostic names the symbol and its entry
   * point.
   *
   * A type-only import is judged by the types that Solid exports. `solid-js` is
   * right for `createStore`, `reconcile` and their types too, because Solid 2
   * exports them there. `SplitProps` is recognized, which upstream's table
   * misspells.
   *
   * Autofixable. A specifier that stands alone has its declaration's module
   * specifier rewritten; one with siblings, or one beside a default binding, is
   * cut out and relocated. A type-only declaration relocates into a type-only
   * one, never into a value import.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/imports.md
   */
  "solid/imports"?: TtscLintRuleSetting;

  /**
   * Reject duplicate JSX props on the same Solid element. Unlike React, Solid
   * silently keeps the first value, so the duplicate is dead code and almost
   * always a typo.
   *
   * The names of events match in any casing, and `on:click` is `onClick`. An
   * element that takes its content in two ways (JSX children, `children`,
   * `innerHTML`, `textContent`) is reported too. In a spread object, the key
   * `[a]` is unknown, where upstream takes it for `a`.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/jsx-no-duplicate-props.md
   */
  "solid/jsx-no-duplicate-props"?: TtscLintRuleSetting;

  /**
   * Reject `javascript:` URLs in the JSX attributes without a namespace
   * (`href`, `src`, ...) — they evaluate the suffix as code in the page context
   * and are a long-standing XSS vector.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/jsx-no-script-url.md
   */
  "solid/jsx-no-script-url"?: TtscLintRuleSetting;

  /**
   * Reject a component, the first name of a member tag such as `<A.B>`, and the
   * directive of `use:name` when nothing in scope declares them.
   *
   * A name that stands only for a type is undefined here, unlike upstream,
   * because rendering it throws at run time. So is a name that another function
   * declares, where upstream takes the names of the first scope in the file for
   * visible everywhere.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/jsx-no-undef.md
   */
  "solid/jsx-no-undef"?: TtscLintRuleSetting;

  /**
   * Report an array passed as the event handler of a DOM element. Solid calls
   * the first item with the second, but no type ties the two together.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/no-array-handlers.md
   */
  "solid/no-array-handlers"?: TtscLintRuleSetting;

  /**
   * Reject destructured Solid component props — destructuring breaks reactivity
   * by reading the property eagerly.
   *
   * A component is what `components-return-once` takes for one, with a single
   * parameter. A default value for the whole parameter is not reported.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/no-destructure.md
   */
  "solid/no-destructure"?: TtscLintRuleSetting;

  /**
   * Reject `innerHTML` unless its value is a constant string of HTML, and
   * `dangerouslySetInnerHTML`, which Solid does not have. A constant string
   * without a tag should be `innerText`, and one beside JSX children overwrites
   * them.
   *
   * Any tag makes a string HTML. Upstream knows the tags by name, and custom
   * elements only by the prefix `x-`, so it rejects a string of other ones. It
   * also rejects a name for a constant string, which is as safe as the string
   * itself and is accepted here.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/no-innerhtml.md
   */
  "solid/no-innerhtml"?: TtscLintRuleSetting;

  /**
   * Reject Solid APIs that rely on ES6 `Proxy`: `new Proxy`, `Proxy.revocable`,
   * imports from `solid-js/store`, a call or a member in a JSX spread, and the
   * `mergeProps` arguments that need one (a function, a spread, or a value of
   * unknown origin whose name has no `props` in it). For shipping to runtimes
   * without `Proxy` support; off by default.
   *
   * Unlike upstream, it also reads `globalThis.Proxy` and the `mergeProps` of a
   * namespace import, which are the same functions, and leaves alone a `Proxy`
   * that the file declares itself.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/no-proxy-apis.md
   */
  "solid/no-proxy-apis"?: TtscLintRuleSetting;

  /**
   * Reject React-style dependency arrays in Solid tracked scopes
   * (`createEffect(() => ..., [deps])`).
   *
   * Type-aware via the Checker: the callee has to resolve to the Solid
   * primitive rather than a same-named local or a shadowing parameter. Enabling
   * this rule therefore puts the whole run on the checker path.
   *
   * The native check requires two arguments, a parameterless function and an
   * array, each written there or behind a name. Unlike upstream, it also reads
   * the primitives of a namespace import. Findings remain untagged: evaluating
   * the array can have effects, so safe deletion is not proven.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/no-react-deps.md
   */
  "solid/no-react-deps"?: TtscLintRuleSetting;

  /**
   * Reject React-specific JSX props such as `className` and `htmlFor` — Solid
   * uses `class` and `for`.
   *
   * Upstream reports them on components too. This rule leaves components alone,
   * because a component may declare a `className` of its own, which the rename
   * would break. Where an element repeats such a prop, each one is reported,
   * and upstream reports the first.
   *
   * The two renames are autofixed by rewriting the name token alone, so the
   * value survives untouched. An element that already has the new name gets no
   * fix. The `key` arm stays diagnostic-only; no deletion or proof of absent
   * DOM attribute effects is supplied.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/no-react-specific-props.md
   */
  "solid/no-react-specific-props"?: TtscLintRuleSetting;

  /**
   * Restrict namespaced JSX attributes (`ns:name={...}`) to the built-in Solid
   * namespaces recognized by the native rule (`on:`, `oncapture:`, `use:`,
   * `prop:`, `attr:`, `bool:`, `xmlns:`, `xlink:`). Namespaced props on
   * components are reported separately. The native rule does not expose an
   * `allowedNamespaces` option.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/no-unknown-namespaces.md
   */
  "solid/no-unknown-namespaces"?: TtscLintRuleSetting;

  /**
   * Report `class={cn({ ... })}` / `clsx(...)` / `classnames(...)` calls so
   * callers can use the reactive `classList={{ ... }}` prop. The native rule
   * supplies a diagnostic without an automatic rewrite.
   *
   * An element that already has `classList` is left alone. Upstream looks for
   * `classlist` there, a name that Solid does not have.
   *
   * Deprecated and off by default upstream.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/prefer-classlist.md
   */
  "solid/prefer-classlist"?: TtscLintRuleSetting;

  /**
   * Report `.map()` calls with a function argument that are themselves a child
   * of an element, recommending Solid's `<For>` for reactive list rendering.
   * The native rule supplies a diagnostic without an automatic rewrite.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/prefer-for.md
   */
  "solid/prefer-for"?: TtscLintRuleSetting;

  /**
   * Report a child of an element that `&&` or `? :` shows, where an arm is an
   * element or a name, and recommend `<Show when={cond}>...</Show>`. This is a
   * style policy; the native rule supplies a diagnostic without an automatic
   * rewrite.
   *
   * An `undefined` arm does not count, unlike upstream, because it shows
   * nothing.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/prefer-show.md
   */
  "solid/prefer-show"?: TtscLintRuleSetting;

  /**
   * Report three ways to lose an update.
   *
   * - An async function where Solid tracks a synchronous one, as in
   *   `createEffect(async () => ...)` or a function that is a child of an
   *   element. `createMemo` may take one, because Solid 2 allows it.
   * - A signal or memo that JSX renders without calling it, as a child or as an
   *   attribute of a DOM element. An event handler and the prop of a component
   *   may take the function itself. The index of a `<For>` row and the item of
   *   an `<Index>` row are signals too.
   * - `const { a } = props`, or the same with a store, in the function that
   *   declares it. In JSX or in another function, such as an effect, something
   *   else tracks the read.
   *
   * Props are the only parameter of a function, with `props` or `Props` in its
   * name or belonging to a component, and the results of `mergeProps` and
   * `splitProps`. Only what a Solid module exports counts, so `createEffect` of
   * another library is left alone. Unlike upstream, so is a parameter that has
   * the name of an import, while the members of a namespace import and the
   * signals of a `mapArray` or `indexArray` whose result is returned count.
   *
   * These are the parts of the upstream rule that one place decides. It also
   * follows each read of a signal, a store and props through derived functions
   * to a tracked scope, and reports untracked reads, writes, results that are
   * not captured, another name for props as in `const d = props`, and an async
   * function in an attribute, in `runWithOwner` and in the function that
   * `createReaction` returns. None of that is reported here. Everything in JSX
   * counts as tracked, where upstream leaves out what Solid reads once: an
   * event handler, the `value` of a provider and a `static*` prop of a
   * component.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/reactivity.md
   */
  "solid/reactivity"?: TtscLintRuleSetting;

  /**
   * Report JSX elements with no meaningful children so they can be written in
   * the self-closing form (`<Foo></Foo>` to `<Foo />`). The native rule is
   * diagnostic-only and exposes no per-component or HTML-element mode.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/self-closing-comp.md
   */
  "solid/self-closing-comp"?: TtscLintRuleSetting;

  /**
   * Report a string as `style`, uppercase letters in the keys of
   * `style={{...}}`, and a nonzero number for a property that needs a unit.
   *
   * Upstream also rejects names that CSS does not know. The type of Solid's
   * `style` prop lists the known ones, so the compiler does that here.
   *
   * Both rules tell a property that needs a unit by its name. Upstream so asks
   * for one on `line-height`, `font-size-adjust`, `stroke-width`,
   * `border-image-width` and `mask-border-width` too, whose syntax in CSS has a
   * bare number, and which are left alone here.
   *
   * A number behind a name is reported as one written there, which upstream
   * does not look for. A number under a computed key that cannot be read is not
   * reported, while upstream asks for a unit there whatever the key is.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/style-prop.md
   */
  "solid/style-prop"?: TtscLintRuleSetting;

  /**
   * Reject an element right inside another one that the HTML parser does not
   * keep there: a block in `<p>`, `<a>` in `<a>`, `<button>` in `<button>`, or
   * a `<tr>` without a `<tbody>`. The DOM then differs from the JSX.
   *
   * A pair that the parser keeps is no finding even where HTML forbids it, as
   * `<input>` in `<button>`.
   *
   * A stray child of `<html>`, and `<big>`, `<center>`, `<listing>`, `<nobr>`,
   * `<strike>` and `<tt>` in `<svg>`, are reported although upstream misses
   * them: it asks the parser only about pairs that its table of HTML's content
   * model rejects, and the table has no entry for these.
   *
   * @reference https://github.com/solidjs-community/eslint-plugin-solid/blob/main/packages/eslint-plugin-solid/docs/validate-jsx-nesting.md
   */
  "solid/validate-jsx-nesting"?: TtscLintRuleSetting;
}
