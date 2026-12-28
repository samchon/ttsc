package linthost

import "testing"

// TestDisplayWidthMatchesPrettierGetStringWidth verifies displayWidth returns
// the number Prettier 3.8.3 returns for each listed string.
//
// These frozen expectations were recorded as Prettier 3.8.3 measurements,
// except the documented tab deviation. The unit compares displayWidth with
// those literals; it does not call Prettier or verify installed-version
// agreement. The literals are not generated from the implementation under test.
//
// Every character outside ASCII is written as an escape on purpose. Several are
// unassigned, several are invisible, and an editor that normalizes text would
// compose the decomposed ones. U+FF00, U+2E9A and U+A4C7 measure 1 precisely
// BECAUSE they are unassigned, so replacing one with its assigned neighbour
// inverts the assertion silently.
//
//  1. Require range tables that a binary search can use.
//  2. Write characters and sequences of each kind that Prettier charges
//     differently.
//  3. Measure each, and require the recorded width.
//
// @evidence contracts/testing.md#behavioral-verification displayWidth must reproduce the frozen Prettier width corpus, including complete versus incomplete emoji sequences, combining code points and the documented one-column tab deviation.
// @evidence contracts/testing.md#independent-expectations The independently supplied frozen literals are recorded as Prettier 3.8.3 measurements, with a documented tab deviation; this unit neither regenerates expectations from displayWidth nor remeasures Prettier. Range shape checks are prerequisites, not proof of installed-version agreement.
// @evidence contracts/testing.md#distinguishing-cases The named matrix retains empty/control, assigned/unassigned, text versus emoji, combining marks, lone selectors, ASCII fast-path DEL and mixed lines. Each t.Run case keeps its name and assertion.
// @evidence contracts/testing.md#execution-ownership TestDisplayWidthMatchesPrettierGetStringWidth is a top-level Go unit selected by the Go tests Evidence claim. It calls its private range-table precondition helper, then displayWidth in each named t.Run case in-process; it installs no consumer, builds no native artifact and starts no formatter child or product host.
func TestDisplayWidthMatchesPrettierGetStringWidth(t *testing.T) {
  assertDisplayWidthOraclePreconditions(t)
  for _, tc := range []struct {
    name  string
    input string
    want  int
  }{
    // Emoji the old range table under-charged.
    {"star", "\u2B50", 2},
    {"check-mark", "\u2705", 2},
    {"cross-mark", "\u274C", 2},
    {"high-voltage", "\u26A1", 2},
    {"watch", "\u231A", 2},
    {"mahjong-red-dragon", "\U0001F004", 2},
    {"hexagram", "\u4DC0", 2},
    {"small-comma", "\uFE50", 2},

    // Emoji sequences: the regex substitution charges each whole.
    {"heart-with-vs16", "\u2764\uFE0F", 2},
    {"keycap-one", "1\uFE0F\u20E3", 2},
    {"waving-hand-skin-tone", "\U0001F44B\U0001F3FD", 2},
    {"zwj-family", "\U0001F468\u200D\U0001F469\u200D\U0001F467", 2},
    // Not every ZWJ chain is an RGI sequence. This one is not, so the regex
    // does not match it whole and its parts are charged: 2 + 1 + 2.
    {"incomplete-zwj-sequence", "\U0001F468\u200D\U0001F469", 5},
    {"regional-indicator-flag", "\U0001F1F0\U0001F1F7", 2},

    // Emoji-regex matches these bare although they default to text
    // presentation, so they are two columns while Emoji_Presentation is false.
    // A `string-width` port charges them 1.
    {"thermometer-text-presentation", "\U0001F321", 2},
    {"eye-text-presentation", "\U0001F441", 2},
    {"detective-text-presentation", "\U0001F575", 2},
    // A skin tone on a base that is itself narrow.
    {"index-pointing-up-skin-tone", "\u261D\U0001F3FD", 2},

    // Ranges the old table over-charged.
    {"ornamental-leaf", "\U0001F650", 1},
    {"circled-number-ten", "\u3248", 1},
    {"unassigned-cjk-radical", "\u2E9A", 1},
    {"unassigned-yi-radical", "\uA4C7", 1},
    {"unassigned-fullwidth", "\uFF00", 1},
    // Half of a flag is not a flag; the regex needs the pair.
    {"lone-regional-indicator", "\U0001F1F0", 1},
    // A copyright sign is an emoji Prettier charges one column.
    {"narrow-emoji-copyright", "\u00A9", 1},

    // Counted per CODE POINT, not per grapheme cluster. Charging a cluster's
    // base alone is what made a `string-width` port wrong on ordinary text.
    {"devanagari-ka-aa", "\u0915\u093E", 2},
    {"hindi-word", "\u0939\u093F\u0902\u0926\u0940", 5},
    {"decomposed-hangul", "\u1112\u1161\u11AB", 4},
    {"base-with-combining-mark", "\uAC00\u0301", 2},

    // Not skipped: only U+0300-U+036F, the C0/C1 controls, and U+FE00-U+FE0F
    // are free. A default-ignorable skip would zero all of these.
    {"hangul-filler", "\u115F", 2},
    {"halfwidth-hangul-filler", "\u3164", 2},
    {"zero-width-non-joiner", "\u200C", 1},
    {"left-to-right-mark", "\u200E", 1},
    {"soft-hyphen", "\u00AD", 1},
    {"zero-width-space", "\u200B", 1},
    {"byte-order-mark", "\uFEFF", 1},
    {"lone-zwj", "\u200D", 1},
    {"lone-keycap-mark", "\u20E3", 1},
    // A variation selector on a base the emoji regex does not match is free,
    // and its base is charged normally.
    {"a-with-vs16", "a\uFE0F", 1},
    {"hash-with-vs16", "#\uFE0F", 1},
    {"lone-variation-selector", "\uFE0F", 0},
    {"lone-combining-mark", "\u0301", 0},

    // Already correct, and must stay correct.
    {"ascii", "a", 1},
    {"ascii-run", "const value = 1;", 16},
    {"hangul-syllable", "\uAC00", 2},
    {"cjk-unified", "\u4E00", 2},
    {"subscript-digit", "\u2080", 1},
    {"empty", "", 0},
    {"control-character", "\x07", 0},
    {"carriage-return-and-newline", "a\r\nb", 2},
    // U+007F rides the printable-ASCII fast path, which the counting loop
    // would have skipped. The fast path is observable, not an optimization.
    {"delete-through-the-ascii-fast-path", "\x7F", 1},

    // The one deliberate deviation: Prettier's loop skips a tab as a control
    // and returns 0. The layout engine emits indentation outside the text it
    // measures, so a tab is charged one column here and tab-stop expansion is
    // `displayWidthFromColumn`'s.
    {"tab-keeps-its-documented-one-column", "\t", 1},

    // A mixed line, the shape the formatter actually measures: five stars cost
    // the same ten columns as ten ASCII characters.
    {"mixed-line", "fn(\"\u2B50\u2B50\u2B50\u2B50\u2B50\", 1);", 20},
  } {
    t.Run(tc.name, func(t *testing.T) {
      if got := displayWidth(tc.input); got != tc.want {
        t.Fatalf("displayWidth(%q) = %d, want %d", tc.input, got, tc.want)
      }
    })
  }
}
