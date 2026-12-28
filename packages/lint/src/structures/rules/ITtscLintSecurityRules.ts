import type { TtscLintRuleSetting } from "../TtscLintRuleSetting";

/**
 * Security-focused TypeScript source rules from `eslint-plugin-security`.
 *
 * Reports likely security smells — non-literal sinks for eval, file I/O, regex
 * construction, child-process spawning, cryptographic primitives — that warrant
 * human review even if no exploit is statically provable.
 *
 * Treat findings as _hints_, not proofs.
 *
 * @reference https://github.com/eslint-community/eslint-plugin-security
 *
 * @evidence contracts/common.md#principled-implementation Named optional security policies use the severity-only union; the representation configures heuristic findings and does not encode a proof that an application is secure.
 * @evidence contracts/common.md#clear-and-simple-design One family groups source-level security concerns while common severity forms remain centralized outside the rule definitions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contract-defined sink-policy identifiers are explicit entries, without consumer exemptions or foreign API mutation in this configuration representation.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies findings as hints and member comments explain false-positive and fix boundaries; paragraph and member separation follow documentation guidance.
 */
export interface ITtscLintSecurityRules {
  /**
   * Detect Trojan-Source bidi control characters (U+202A, U+202E, ...) hidden
   * inside source.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-bidi-characters.md
   */
  "security/detect-bidi-characters"?: TtscLintRuleSetting;

  /**
   * Detect Buffer reads and writes called with a literal `true` in the position
   * of `noAssert`, which made Node before version 10 skip its bounds checks.
   *
   * The rule goes by the method name and does not resolve the receiver.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-buffer-noassert.md
   */
  "security/detect-buffer-noassert"?: TtscLintRuleSetting;

  /**
   * Detect `child_process.exec` calls whose command cannot be resolved as a
   * static expression, through any import, require, `process.getBuiltinModule`
   * or variable that holds the module. A `require("child_process")` is reported
   * when the code neither names the module nor reads a member of it. `execSync`
   * and `spawn` are not checked.
   *
   * Non-literal commands are the canonical shell-injection sink in Node
   * services.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-child-process.md
   */
  "security/detect-child-process"?: TtscLintRuleSetting;

  /**
   * Detect assignments of `false` to a member named `escapeMarkup`, which turns
   * off HTML entity escaping in the template engines that have this option. An
   * option in an object literal is not read.
   *
   * Result: an unguarded XSS sink for caller-controlled strings.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-disable-mustache-escape.md
   */
  "security/detect-disable-mustache-escape"?: TtscLintRuleSetting;

  /**
   * Detect `eval(...)` calls whose argument the source does not fix. A string,
   * a join of strings, and a variable that keeps one are fixed.
   *
   * The rule flags the call shape, not proven taint.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-eval-with-expression.md
   */
  "security/detect-eval-with-expression"?: TtscLintRuleSetting;

  /**
   * Detect `new Buffer(input)` constructions with non-literal input —
   * historical source of allocation-disclosure bugs.
   *
   * The three successors — `Buffer.from`, `Buffer.alloc`, `Buffer.allocUnsafe`
   * — are offered as editor suggestions and none is applied automatically:
   * which one is correct depends on the argument, which this rule fires
   * precisely because it cannot read. The rule stays untagged because another
   * script or runtime can define the `Buffer` that the file does not declare.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-new-buffer.md
   */
  "security/detect-new-buffer"?: TtscLintRuleSetting;

  /**
   * Detect a call of `express.csrf()` before one of `express.methodOverride()`
   * in the same file, which lets the CSRF token be bypassed.
   *
   * The object is the module `express`, or an `express` that the file does not
   * declare. A bare `csrf()` and a parameter of that name do not count. The
   * rule compares the order in the source, not the order in which the
   * middleware runs.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-no-csrf-before-method-override.md
   */
  "security/detect-no-csrf-before-method-override"?: TtscLintRuleSetting;

  /**
   * Detect `fs` calls (`readFile`, `writeFile`, `createReadStream`, ...) whose
   * filename argument cannot be resolved by the native static recognizer.
   *
   * Dynamic filenames are the standard path-traversal sink; sanitise or
   * allow-list before the call.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-non-literal-fs-filename.md
   */
  "security/detect-non-literal-fs-filename"?: TtscLintRuleSetting;

  /**
   * Detect `new RegExp(...)` and `RegExp(...)` calls whose pattern argument
   * cannot be resolved by the native static recognizer.
   *
   * Caller-controlled patterns can both trigger catastrophic backtracking and
   * let an attacker reshape the matcher to bypass intended validation.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-non-literal-regexp.md
   */
  "security/detect-non-literal-regexp"?: TtscLintRuleSetting;

  /**
   * Detect `require(...)` calls whose specifier the native static-expression
   * recognizer cannot resolve; this does not prove runtime caller control.
   *
   * A dynamic specifier lets caller-controlled data choose the module to load,
   * bypassing any module allow-list on Node.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-non-literal-require.md
   */
  "security/detect-non-literal-require"?: TtscLintRuleSetting;

  /**
   * Detect dynamic bracket-access such as `obj[req.body.x] = ...`, which can
   * let caller-controlled keys overwrite prototype-shaped properties or pull
   * out unintended fields.
   *
   * Fires on virtually any computed property access; expect a high
   * false-positive rate in normal application code.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-object-injection.md
   */
  "security/detect-object-injection"?: TtscLintRuleSetting;

  /**
   * Detect direct equality comparisons with a variable that names a secret (`if
   * (token === expected)`) — use `crypto.timingSafeEqual` instead.
   *
   * The names are `password`, `passwd`, `secret`, `api`, `apiKey`, `api_key`,
   * `token`, `auth`, `pass` and `hash`, in any letter case. A longer name or a
   * member, such as `tokenCount` or `token.kind`, is not reported.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-possible-timing-attacks.md
   */
  "security/detect-possible-timing-attacks"?: TtscLintRuleSetting;

  /**
   * Detect `crypto.pseudoRandomBytes`, Node's deprecated alias of
   * `crypto.randomBytes`.
   *
   * Use the supported `crypto.randomBytes` name. The alias uses the same
   * cryptographically secure generator; this rule reports the deprecated name.
   *
   * The member name alone is rewritten to `randomBytes`. The edit is automatic
   * when the object is proven to be an import or require of Node `crypto`, and
   * an editor suggestion otherwise, because another script or runtime can
   * define a `crypto` that the file does not declare. The rule stays untagged
   * for the same reason.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-pseudoRandomBytes.md
   */
  "security/detect-pseudoRandomBytes"?: TtscLintRuleSetting;

  /**
   * Detect regular expressions with catastrophic backtracking potential
   * (ReDoS), which are groups repeated without bound that repeat a part without
   * bound themselves. Regex literals, and `RegExp` with a literal pattern with
   * or without `new`, are read.
   *
   * Matching caller-controlled input against such a pattern can block the event
   * loop for seconds.
   *
   * @reference https://github.com/eslint-community/eslint-plugin-security/blob/main/docs/rules/detect-unsafe-regex.md
   */
  "security/detect-unsafe-regex"?: TtscLintRuleSetting;
}
