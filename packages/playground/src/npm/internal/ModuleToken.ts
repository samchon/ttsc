/**
 * One piece of a module, as coarse as the search for its specifiers allows.
 *
 * @evidence contracts/common.md#principled-implementation The kinds separate what can name a package from what never can, and a member name from a keyword of the same spelling.
 * @evidence contracts/common.md#clear-and-simple-design Four kinds are enough for the module-loading forms; nothing else is kept of the source.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every value is taken from the source, and what has no static value says so by its kind.
 * @evidence contracts/common.md#meaningful-documentation Each kind states what it holds.
 */
export type ModuleToken =
  // An identifier or keyword. `member` marks `obj.name`, `obj?.name` and
  // `this.#name`, which are neither a keyword nor a free binding.
  | { kind: "word"; value: string; member: boolean }
  // A quoted string with its escapes decoded, or a template without
  // substitution and escape.
  | { kind: "string"; value: string; template?: true }
  // A punctuation character, or a compound one that ModuleLexicalContext or
  // the search for a call has to know as a whole.
  | { kind: "punct"; value: string }
  // A number, a regular expression, or a part of any other template. Its
  // contents can never be a static specifier.
  | { kind: "other" };
