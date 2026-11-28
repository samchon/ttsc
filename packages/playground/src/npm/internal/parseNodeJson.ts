/**
 * Parse JSON text the way Node reads a `package.json` or requires a `.json`
 * module: a leading UTF-8 byte order mark is skipped, and anything else keeps
 * `JSON.parse`'s error. The playground's installer and sandbox `require` stand
 * in for Node in the browser, so they read package files by Node's rule.
 *
 * @evidence contracts/common.md#principled-implementation Exactly the leading marker Node strips before parsing is removed.
 * @evidence contracts/common.md#clear-and-simple-design The installer and the sandbox `require` share this one parse.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No other character is altered, so malformed JSON still fails.
 * @evidence contracts/common.md#meaningful-documentation The comment names Node's rule and why the browser sandbox follows it.
 */
export function parseNodeJson(text: string): unknown {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}
