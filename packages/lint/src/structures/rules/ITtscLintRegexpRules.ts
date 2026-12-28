import type { TtscLintRuleSetting } from "../TtscLintRuleSetting";

/**
 * Regular-expression rules from `eslint-plugin-regexp`.
 *
 * These rules check the structure of regex literals — emptiness, uselessness,
 * flag ordering, shorthand classes, Unicode support.
 *
 * Some rules duplicate (and supersede) the regex-related rules in
 * {@link ITtscLintCoreRules}; both ids exist so projects can keep the legacy
 * ESLint names alongside the regexp-plugin variants. Native automatic fixes and
 * suggestions are withheld when the rewritten literal fails the pinned
 * compiler's diagnostic-free regexp admission gate; that gate is not an
 * independent proof of equivalent matching behavior.
 *
 * @reference https://github.com/ota-meshi/eslint-plugin-regexp
 *
 * @evidence contracts/common.md#principled-implementation Optional regexp keys map to severity-only settings, preserving separate rule identities for regex structure, flags and equivalent spellings.
 * @evidence contracts/common.md#clear-and-simple-design Regex policies share one family map; aliases of core checks remain explicit keys rather than a second setting construction mechanism.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Legacy and regexp identities are documented supported names, and the map adds no runtime regex patch or fixture-specific configuration.
 * @evidence contracts/common.md#meaningful-documentation Native comments distinguish diagnostics, automatic fixes and flag suggestions, including semantic boundaries; paragraphs, member spacing and tag separation follow documentation guidance.
 */
export interface ITtscLintRegexpRules {
  /**
   * Reject ASCII control characters in regex literals. Unlike the bare core
   * check, it also reports a raw one behind a backslash.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-control-character.html
   */
  "regexp/no-control-character"?: TtscLintRuleSetting;

  /**
   * Reject duplicate literal characters inside simple regex character classes
   * (`/[aa]/`). Whole escape atoms are decoded before comparison. Unicode modes
   * (`u` and `v`) compare code points; legacy mode compares UTF-16 code units.
   * Distinct accented characters do not become duplicates because their UTF-8
   * encodings share bytes.
   *
   * Range overlap and `v`-mode set expressions remain outside this simple-class
   * subset. The rule reports a diagnostic without an automatic edit.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-dupe-characters-character-class.html
   */
  "regexp/no-dupe-characters-character-class"?: TtscLintRuleSetting;

  /**
   * Reject empty alternatives in a disjunction (`/a||b/`), which silently match
   * the empty string.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-empty-alternative.html
   */
  "regexp/no-empty-alternative"?: TtscLintRuleSetting;

  /**
   * Reject empty capturing groups such as `/()/`.
   *
   * The group shifts the numbering of every later backreference and capture
   * slot while only ever capturing the empty string — almost always a leftover
   * from an unfinished edit.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-empty-capturing-group.html
   */
  "regexp/no-empty-capturing-group"?: TtscLintRuleSetting;

  /**
   * Reject empty regex character classes (`[]`). Alias of the bare core check.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-empty-character-class.html
   */
  "regexp/no-empty-character-class"?: TtscLintRuleSetting;

  /**
   * Reject empty non-capturing groups such as `/(?:)/`.
   *
   * The group contributes nothing to the match and is virtually always a
   * leftover from a deleted inner pattern.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-empty-group.html
   */
  "regexp/no-empty-group"?: TtscLintRuleSetting;

  /**
   * Reject empty lookaround assertions such as `/(?=)/` or `/(?!)/`.
   *
   * An empty positive lookaround always matches; an empty negative lookaround
   * never matches. The assertion either collapses to a no-op or breaks the
   * surrounding pattern.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-empty-lookarounds-assertion.html
   */
  "regexp/no-empty-lookarounds-assertion"?: TtscLintRuleSetting;

  /**
   * Reject a visible character of several parts in a class or before a
   * quantifier. A class matches each part alone, and a quantifier repeats the
   * last part only.
   *
   * A joined emoji, a national flag and a letter with a combining mark have
   * several parts. Without the `u` or `v` flag, every character beyond U+FFFF
   * has two. The rule reads the characters as they are written, so it does not
   * judge an escape such as `\u{1f44d}`.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-misleading-unicode-character.html
   */
  "regexp/no-misleading-unicode-character"?: TtscLintRuleSetting;

  /**
   * Reject character classes of one member such as `/[x]/`, `/[.]/` or
   * `/[\d]/`, which mean the same without the brackets.
   *
   * Accepted are `[=]`, as upstream does by default, `[\b]`, which is a
   * backspace, and a class whose member would join the token before it:
   * `/(a)\1[0]/` is not `/(a)\10/`. In a class nested in a `v`-mode class, only
   * a letter or digit is reported. The rule offers no fix.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-useless-character-class.html
   */
  "regexp/no-useless-character-class"?: TtscLintRuleSetting;

  /**
   * Reject unnecessary escapes inside regex literals. Alias of core
   * `no-useless-escape` for regex contexts.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-useless-escape.html
   */
  "regexp/no-useless-escape"?: TtscLintRuleSetting;

  /**
   * Reject regex flags that the literal does not exercise — `i` on a pattern
   * with no case-variable character, `m` on a pattern with no `^`/`$`
   * assertion. Autofixable: the diagnostic names the dead flags and the fix
   * deletes exactly those, leaving the live ones in place.
   *
   * Cleans up flag combos that suggest behavior the pattern can never trigger.
   * A character is case-variable wherever it sits, so `/[a-z]/i` keeps its flag
   * (the flag is what extends the class to `A-Z`), and a `^` or `$` inside a
   * character class is a plain character that does not save `m`. Patterns the
   * rule cannot settle from the source — a Unicode property escape, a
   * backreference, a `v`-mode set-notation class — count as using the flag.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-useless-flag.html
   */
  "regexp/no-useless-flag"?: TtscLintRuleSetting;

  /**
   * Reject quantifiers without which the literal matches the same text:
   * constant-one counts (`/a{1}/`, `/a{1,1}/`), `?` on patterns already
   * matching the empty string (`/(?:a+|b*)?/`), and quantifiers on
   * non-consuming atoms (`/(?:\b)+/`).
   *
   * Unlike upstream, a `?` that changes the match is left alone, as in
   * `/(?:|a)?/`: the group alone tries the empty string first, and with the `?`
   * it tries `a` first. `/(?:\b)?/` is left alone too, because the `?` makes
   * the assertion optional.
   *
   * Autofixable for the constant-one count, except where the next character
   * would change the meaning of the deletion: a lazy marker (`/a{1}?/` is
   * "exactly one", not optional) or a digit (`/\1{1}2/` would fuse into
   * backreference twelve).
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-useless-quantifier.html
   */
  "regexp/no-useless-quantifier"?: TtscLintRuleSetting;

  /**
   * Reject equal min/max quantifiers (`/a{2,2}/`) in favor of `/a{2}/`.
   * Autofixable.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-useless-two-nums-quantifier.html
   */
  "regexp/no-useless-two-nums-quantifier"?: TtscLintRuleSetting;

  /**
   * Reject zero-repeat quantifiers (`/a{0}/`, `/a{0,0}/`), which match nothing
   * in place of the atom.
   *
   * Diagnostic-only: the correction is to delete the atom or repair the bound,
   * and which one was meant is not recoverable from the source.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-zero-quantifier.html
   */
  "regexp/no-zero-quantifier"?: TtscLintRuleSetting;

  /**
   * Prefer `\d` over `[0-9]` in regex literals. Autofixable.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/prefer-d.html
   */
  "regexp/prefer-d"?: TtscLintRuleSetting;

  /**
   * Prefer `+` over `{1,}` in regex literals. Autofixable.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/prefer-plus-quantifier.html
   */
  "regexp/prefer-plus-quantifier"?: TtscLintRuleSetting;

  /**
   * Prefer `?` over `{0,1}` in regex literals. Autofixable; a lazy `{0,1}`
   * correctly becomes `??`.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/prefer-question-quantifier.html
   */
  "regexp/prefer-question-quantifier"?: TtscLintRuleSetting;

  /**
   * Prefer `*` over `{0,}` in regex literals. Autofixable.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/prefer-star-quantifier.html
   */
  "regexp/prefer-star-quantifier"?: TtscLintRuleSetting;

  /**
   * Prefer `\w` over `[A-Za-z0-9_]` in regex literals. Autofixable for both
   * accepted spellings.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/prefer-w.html
   */
  "regexp/prefer-w"?: TtscLintRuleSetting;

  /**
   * Require regex literals to use the `u` or `v` flag, so Unicode-property
   * escapes and surrogate-pair handling stay predictable.
   *
   * Offers `u` and `v` as editor suggestions rather than an automatic fix: both
   * satisfy the rule, and both change what the pattern matches.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/require-unicode-regexp.html
   */
  "regexp/require-unicode-regexp"?: TtscLintRuleSetting;

  /**
   * Require regex literals to use the `v` flag specifically — the stricter
   * Unicode-sets mode that enables set notation, string properties, and
   * stricter escape rules on top of `u`.
   *
   * Choose this over `require-unicode-regexp` only on engines that ship
   * ES2024-era regex. Offers one editor suggestion, which replaces an existing
   * `u` because the two flags are mutually exclusive.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/require-unicode-sets-regexp.html
   */
  "regexp/require-unicode-sets-regexp"?: TtscLintRuleSetting;

  /**
   * Require regex flags to appear in canonical alphabetical order (`dgimsuvy`).
   *
   * Stable ordering keeps diffs small and lets readers compare flag sets at a
   * glance. Autofixable: a permutation of a flag run cannot change what the
   * literal matches.
   *
   * @reference https://ota-meshi.github.io/eslint-plugin-regexp/rules/sort-flags.html
   */
  "regexp/sort-flags"?: TtscLintRuleSetting;
}
