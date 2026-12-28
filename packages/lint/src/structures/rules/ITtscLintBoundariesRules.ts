import type { TtscLintRuleOptionsSetting } from "../TtscLintRuleSetting";
import type {
  ITtscLintBoundariesDependenciesRuleOptions,
  ITtscLintBoundariesElementTypesRuleOptions,
  ITtscLintBoundariesEntryPointRuleOptions,
  ITtscLintBoundariesExternalRuleOptions,
  ITtscLintBoundariesNoPrivateRuleOptions,
  ITtscLintBoundariesNoUnknownRuleOptions,
} from "./ITtscLintBoundariesRuleOptions";

/**
 * Architecture-boundary rules that enforce import direction and module
 * visibility between configured source-path _elements_ (layers, features, apps
 * in a monorepo).
 *
 * Every rule judges the file that an import names, whether the specifier is
 * relative or a path alias. An alias is followed to a file that has an import
 * or an export. An import that resolves outside `node_modules` is local, and
 * `boundaries/external` checks the others by their specifier.
 *
 * @reference https://github.com/javierbrea/eslint-plugin-boundaries
 *
 * @evidence contracts/common.md#principled-implementation Each optional boundaries identifier pairs its severity with the policy object for that operation; omission leaves that rule unspecified rather than prescribing an import policy.
 * @evidence contracts/common.md#clear-and-simple-design Six named entries keep dependency, visibility and external-package policies separate while sharing the severity-plus-options tuple representation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The keys name public boundary rules and the values use their declared option interfaces, with no consumer-specific escape type.
 * @evidence contracts/common.md#meaningful-documentation Family prose explains source-file classification and member comments describe each policy's purpose; paragraphs, member spacing and acknowledgment separation follow the documentation guidance.
 */
export interface ITtscLintBoundariesRules {
  /**
   * Enforce allowed dependency directions between configured source-path
   * element types.
   *
   * Element entries declare type labels and matching paths. The separate rules
   * list selects source types and allowed or rejected target types. Imports
   * that fall outside the allow-list are reported.
   *
   * An import within one element is not a dependency between elements and is
   * never checked, and neither is a file of no element. Only `import` and
   * `export ... from` declarations are checked.
   *
   * @reference https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/docs/rules/element-types.md
   */
  "boundaries/element-types"?: TtscLintRuleOptionsSetting<ITtscLintBoundariesElementTypesRuleOptions>;

  /**
   * Require imports that cross element boundaries to target the importee
   * element's configured public entry files (typically `index.ts`), so the
   * public surface of each element is explicit.
   *
   * Only `import` and `export ... from` declarations are checked.
   *
   * @reference https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/docs/rules/entry-point.md
   */
  "boundaries/entry-point"?: TtscLintRuleOptionsSetting<ITtscLintBoundariesEntryPointRuleOptions>;

  /**
   * Restrict external package imports by package or specifier pattern.
   *
   * Useful for forbidding direct imports of an underlying library when a
   * project-local facade exists. A path alias of a project file is no package.
   *
   * @reference https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/docs/rules/external.md
   */
  "boundaries/external"?: TtscLintRuleOptionsSetting<ITtscLintBoundariesExternalRuleOptions>;

  /**
   * Reject imports of files declared _private_ by an element from outside that
   * element.
   *
   * Combines with `element-types` to keep implementation details hidden. Only
   * `import` and `export ... from` declarations are checked.
   *
   * @reference https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/docs/rules/no-private.md
   */
  "boundaries/no-private"?: TtscLintRuleOptionsSetting<ITtscLintBoundariesNoPrivateRuleOptions>;

  /**
   * Reject imports of a project file that falls under no configured element.
   *
   * Catches stray files that escape the project's boundary map.
   *
   * @reference https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/docs/rules/no-unknown-dependencies.md
   */
  "boundaries/no-unknown"?: TtscLintRuleOptionsSetting<ITtscLintBoundariesNoUnknownRuleOptions>;

  /**
   * Enforce unified, direction-aware dependency policies.
   *
   * Policies can select the importing and imported element, dependency origin,
   * resolved path, entry/private/unknown state, import kind, syntax kind, and
   * imported names. TypeScript path aliases are classified by their resolved
   * source file rather than by the written specifier.
   *
   * @reference https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/packages/website/docs/rules/dependencies.md
   */
  "boundaries/dependencies"?: TtscLintRuleOptionsSetting<ITtscLintBoundariesDependenciesRuleOptions>;
}
