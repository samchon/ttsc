/**
 * Verifies regexp/no-misleading-unicode-character: visible grapheme is multi-code-unit.
 *
 * Pins the characters that render as one but have several parts: a class such
 * as `/[👍]/` matches each part alone, and a quantifier repeats the last one.
 *
 * 1. Declare a class with a non-BMP character, one with a flag, and a quantifier
 *    behind an emoji.
 * 2. Assert each is flagged, and none with the `u` flag or a group around it.
 */
// expect: regexp/no-misleading-unicode-character error
const unicode = /[👍]/;
// expect: regexp/no-misleading-unicode-character error
const flag = /[🇯🇵]/u;
// expect: regexp/no-misleading-unicode-character error
const repeated = /👍+/;
const whole = /[👍]|(?:🇯🇵)+/u;

JSON.stringify([unicode, flag, repeated, whole]);
