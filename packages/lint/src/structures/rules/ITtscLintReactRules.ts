import type {
  TtscLintRuleOptionsSetting,
  TtscLintRuleSetting,
} from "../TtscLintRuleSetting";
import type { ITtscLintReactOnlyExportComponentsRuleOptions } from "./ITtscLintReactRuleOptions";

/**
 * React TSX rules.
 *
 * Bundles rules from `eslint-plugin-react`, `eslint-plugin-react-hooks`, and
 * `eslint-plugin-react-refresh` under one namespace, matching Oxlint's
 * `react/*` plugin layout. Performance-only rules live in a separate
 * {@link ITtscLintReactPerfRules} family because they are opt-in toggles rather
 * than correctness checks.
 *
 * @reference https://github.com/jsx-eslint/eslint-plugin-react
 *
 * @evidence contracts/common.md#principled-implementation Explicit react keys use severity-only settings except only-export-components, which retains its typed Fast Refresh options slot; optional properties allow independent policy selection.
 * @evidence contracts/common.md#clear-and-simple-design JSX, Hooks and refresh policies share the public react namespace, while the separate react-perf family owns allocation-policy configuration.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Public React identifiers and the one declared options schema form the extension boundary without mutating React internals or accepting arbitrary built-in options.
 * @evidence contracts/common.md#meaningful-documentation Native family prose explains the namespace composition and member comments describe JSX, Hook and refresh responsibilities; paragraphs and property spacing follow documentation guidance.
 */
export interface ITtscLintReactRules {
  /**
   * Require explicit, valid `type` values on JSX `<button>` elements
   * (`"button"`, `"submit"`, `"reset"`) — the HTML default of `"submit"` causes
   * accidental form submissions. `React.createElement("button")` needs one too,
   * and both arms of a condition have to be valid.
   *
   * Unlike upstream, any other expression, such as `type={kind}`, is accepted,
   * because the type of the prop already allows only the three values. A
   * function imported or stored under another name, such as `h`, is still
   * `createElement`, where upstream asks for that name.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/button-has-type.md
   */
  "react/button-has-type"?: TtscLintRuleSetting;

  /**
   * Report anonymous function arguments to calls named `memo` or `forwardRef`
   * unless the call has a named declaration/property host or default export.
   * Named function arguments are accepted; a later `displayName` assignment is
   * not resolved by this source policy.
   *
   * Anonymous wrappers leave the resulting component nameless in React DevTools
   * and runtime stack frames.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/display-name.md
   */
  "react/display-name"?: TtscLintRuleSetting;

  /**
   * Detect high-confidence missing identifiers in React Hook dependency arrays
   * (`useEffect`, `useLayoutEffect`, `useInsertionEffect`, `useMemo`,
   * `useCallback`).
   *
   * @reference https://react.dev/reference/react/useEffect#specifying-reactive-dependencies
   */
  "react/exhaustive-deps"?: TtscLintRuleSetting;

  /**
   * Report a source-recognized component or Hook nested inside another such
   * function when the nested function contains a recognized Hook call.
   *
   * Each render rebuilds the inner function, giving it a new identity that
   * discards its state and breaks memoization.
   *
   * @reference https://react.dev/reference/rules/components-and-hooks-must-be-pure
   */
  "react/component-hook-factories"?: TtscLintRuleSetting;

  /**
   * Require JSX `<iframe>` elements to declare a `sandbox` attribute, which
   * restricts what embedded content can do (scripts, forms, navigation).
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/iframe-missing-sandbox.md
   */
  "react/iframe-missing-sandbox"?: TtscLintRuleSetting;

  /**
   * Report assignment and increment/decrement writes through member accesses
   * rooted in source-recognized props or state bindings inside a component or
   * Hook, destructured ones included. Other Hook return values and mutator
   * calls are not inferred, and `.current` of a value named as a ref is
   * writable.
   *
   * React treats these as read-only; mutating a memoized value can desync
   * renders from the dependencies React tracked it under.
   *
   * @reference https://react.dev/reference/rules/components-and-hooks-must-be-pure
   */
  "react/immutability"?: TtscLintRuleSetting;

  /**
   * Require `key` props on JSX elements produced from arrays or `.map(...)`
   * calls — React uses the key to track list identity across renders.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-key.md
   */
  "react/jsx-key"?: TtscLintRuleSetting;

  /**
   * Reject a JSX prop name written twice on the same element, where the later
   * one overwrites the earlier. Names that differ in case are two props.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-duplicate-props.md
   */
  "react/jsx-no-duplicate-props"?: TtscLintRuleSetting;

  /**
   * Reject `javascript:` URLs in JSX URL-like props such as `href` and `src`.
   *
   * Such URLs evaluate the URL body as script — the same code-execution surface
   * as `eval`, and a common XSS vector when the value is user-controlled.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-script-url.md
   */
  "react/jsx-no-script-url"?: TtscLintRuleSetting;

  /**
   * Report statically known `target="_blank"` JSX attributes without a known
   * `rel` value containing the substring `noreferrer`. The native check does
   * not validate a complete relationship-token set or browser behavior. An
   * element without `href`, or whose literal `href` has no scheme or host, is
   * accepted.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-target-blank.md
   */
  "react/jsx-no-target-blank"?: TtscLintRuleSetting;

  /**
   * Reject JSX elements whose tag is an uppercase identifier with no
   * value-level declaration anywhere in the source file.
   *
   * Lowercase tags are intrinsic HTML; qualified `<Foo.Bar>` forms are skipped
   * because resolving the outer name requires module-level information that
   * belongs to the type checker.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-undef.md
   */
  "react/jsx-no-undef"?: TtscLintRuleSetting;

  /**
   * Reject JSX fragments that wrap exactly one element child or have no
   * meaningful content — the child (or nothing) can be returned directly.
   *
   * Covers both the short `<>...</>` form and explicit `<Fragment>` /
   * `<React.Fragment>` elements.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/jsx-no-useless-fragment.md
   */
  "react/jsx-no-useless-fragment"?: TtscLintRuleSetting;

  /**
   * Reject `key={index}` patterns inside JSX lists — array index keys reorder
   * incorrectly on insertion.
   *
   * A key built from the index is reported too: a template, an operation such
   * as `index + 1`, `String(index)` or `index.toString()`. The rule knows the
   * index that `map`, `flatMap`, `forEach`, `filter`, `find`, `findIndex`,
   * `every`, `some`, `reduce`, `reduceRight`, `Children.map` and
   * `Children.forEach` hand to a callback, at any depth inside it. It reads the
   * `key` of `React.createElement` and `React.cloneElement` as well.
   *
   * Upstream compares spellings, while this rule asks what a name stands for.
   * So it also reports `index!`, `index as number`, a quoted `"key"` and the
   * two functions in a variable, and leaves alone a parameter that shadows the
   * index.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-array-index-key.md
   */
  "react/no-array-index-key"?: TtscLintRuleSetting;

  /**
   * Reject passing children through an explicit `children` JSX prop.
   *
   * The nested-tag form is shorter, mirrors HTML, and avoids the
   * double-children footgun where a `children` prop and nested JSX both target
   * the same slot.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-children-prop.md
   */
  "react/no-children-prop"?: TtscLintRuleSetting;

  /**
   * Reject `dangerouslySetInnerHTML` altogether.
   *
   * The prop bypasses React's escaping and injects raw HTML into the DOM — a
   * common XSS vector when the input is not sanitized upstream.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-danger.md
   */
  "react/no-danger"?: TtscLintRuleSetting;

  /**
   * Reject combining `dangerouslySetInnerHTML` with JSX children or a
   * `children` prop. React throws at runtime in this case.
   *
   * A prop counts in JSX, in an object of the file that `{...props}` spreads,
   * and in `React.createElement`.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-danger-with-children.md
   */
  "react/no-danger-with-children"?: TtscLintRuleSetting;

  /**
   * Reject direct writes to `this.state` outside constructor initialization.
   * Use `this.setState(...)` instead.
   *
   * An assignment, `++` or `--` is a write, also on a nested member. The rule
   * reads classes that extend `Component` or `PureComponent` and the argument
   * of `createReactClass`. A constructor may write the state, but a callback in
   * it may not.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-direct-mutation-state.md
   */
  "react/no-direct-mutation-state"?: TtscLintRuleSetting;

  /**
   * Reject `findDOMNode(...)` calls.
   *
   * The API is deprecated, blocks future React internals work, and breaks
   * component abstraction by reaching across composition boundaries; attach a
   * `ref` to the target element instead.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-find-dom-node.md
   */
  "react/no-find-dom-node"?: TtscLintRuleSetting;

  /**
   * Reject `this.isMounted()` inside a method of a class or an object.
   *
   * The API is deprecated, and anti-patterns around it usually hide a memory
   * leak in async callbacks; cancel the work in `componentWillUnmount`
   * instead.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-is-mounted.md
   */
  "react/no-is-mounted"?: TtscLintRuleSetting;

  /**
   * Reject JSX refs written as a string literal (`ref="myInput"`). As upstream
   * does by default, a template literal is accepted. `this.refs` is not
   * reported, because React allows a component its own since 18.3.
   *
   * The API is legacy, slated for removal, and has well-known issues with
   * static typing, owner tracking, and stale references; use `useRef` or a
   * callback ref instead.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-string-refs.md
   */
  "react/no-string-refs"?: TtscLintRuleSetting;

  /**
   * Reject unescaped `>`, `"`, `'`, and `}` characters in JSX text content —
   * they render literally and almost always come from forgotten HTML escaping.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/no-unescaped-entities.md
   */
  "react/no-unescaped-entities"?: TtscLintRuleSetting;

  /**
   * Keep React Fast Refresh component modules from exporting non-component
   * values.
   *
   * In a file that exports a component, every other exported value is reported
   * unless an option allows it. So are `export *`, a default export without a
   * name, and a component that the file declares but never exports, when it
   * exports no component at all.
   *
   * The rule reads `.tsx` and `.jsx` files, except those with `.test.`,
   * `.spec.`, `.cy.` or `.stories.` in the name.
   *
   * @reference https://github.com/ArnaudBarre/eslint-plugin-react-refresh/blob/main/README.md
   */
  "react/only-export-components"?: TtscLintRuleOptionsSetting<ITtscLintReactOnlyExportComponentsRuleOptions>;

  /**
   * Reject reading or writing `ref.current` during render.
   *
   * Refs persist mutably across renders without re-rendering, so touching them
   * in render breaks the pure-render contract and produces inconsistent output
   * between render passes. The first write under `if (ref.current === null)`
   * initializes the ref and is accepted.
   *
   * @reference https://react.dev/reference/rules/components-and-hooks-must-be-pure
   */
  "react/refs"?: TtscLintRuleSetting;

  /**
   * Enforce the Rules of Hooks: only call Hooks at the top level of a component
   * or custom Hook, never inside conditionals, loops, or nested functions.
   *
   * @reference https://react.dev/reference/rules/rules-of-hooks
   */
  "react/rules-of-hooks"?: TtscLintRuleSetting;

  /**
   * Report calls that set state before the callback of `useEffect`,
   * `useLayoutEffect` or `useInsertionEffect` returns, directly or through a
   * function of the component.
   *
   * A call in a function inside the callback, one after an `await` and one that
   * stores or depends on the value of a ref are accepted.
   *
   * @reference https://react.dev/reference/eslint-plugin-react-hooks/lints/set-state-in-effect
   */
  "react/set-state-in-effect"?: TtscLintRuleSetting;

  /**
   * Reject calling `setState` during render.
   *
   * Render must stay pure; queuing an update from the render body schedules
   * another render that queues another update, producing an infinite render
   * loop. A call that a condition or an earlier `return` can skip is accepted.
   *
   * @reference https://react.dev/reference/rules/components-and-hooks-must-be-pure
   */
  "react/set-state-in-render"?: TtscLintRuleSetting;

  /**
   * Reject a literal text, number or truth value as the `style` prop, as in
   * `style="color: red"`. A constant of the file that holds one counts too, and
   * so does the `style` of `React.createElement`.
   *
   * The rule leaves every other expression alone and does not ask for its type.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/style-prop-object.md
   */
  "react/style-prop-object"?: TtscLintRuleSetting;

  /**
   * Report block-bodied `useMemo` callbacks with no own return statement. A
   * bare `return` satisfies this syntax check; returned types are not
   * inferred.
   *
   * A block-bodied callback without `return` memoizes `undefined`, silently
   * discarding the intended computation — a common mistake when wrapping an
   * object literal in `{ ... }` instead of `({ ... })`.
   *
   * @reference https://react.dev/reference/react/useMemo
   */
  "react/use-memo"?: TtscLintRuleSetting;

  /**
   * Reject `children` or `dangerouslySetInnerHTML` on void DOM elements
   * (`<img>`, `<br>`, `<input>`, etc.).
   *
   * Void elements have no content model, so React throws at render time when
   * you try to give them any.
   *
   * @reference https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/void-dom-elements-no-children.md
   */
  "react/void-dom-elements-no-children"?: TtscLintRuleSetting;
}
