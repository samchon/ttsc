package linthost

import (
  "slices"
  "strings"
  "testing"
)

// TestFormatJsdocSortsTags verifies where `sortTags` puts the tags of a comment,
// and which comments it leaves alone (samchon/ttsc#3606).
//
// The option was accepted and ignored. A sort can also do harm: a tag has to keep
// its lines, and a comment that describes several declarations must not give the
// tags of one to another.
//
//  1. Sort one tag of every rank from the reversed order, with the option on.
//  2. Sort tags of one rank, several groups, tags with several lines, code,
//     synonyms, other line ends and comments without a line of their own.
//  3. Leave the comments whose tags cannot move safely, and all of them with the
//     option off.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources, its edits are applied once and the result must be settled, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations The ranks are TAGS_ORDER of prettier-plugin-jsdoc 1.8.0, written out here by name. Every other text is authored by hand.
// @evidence contracts/testing.md#distinguishing-cases Each comment that stays holds two tags in the wrong order, so only its own condition explains the result. Groups are tried with and without a template.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatJsdocSortsTags(t *testing.T) {
  const sorted = `{"sortTags":true}`
  // comment writes a block with one line for each given one.
  comment := func(lines ...string) string {
    return "/**\n * " + strings.Join(lines, "\n * ") + "\n */\nexport const x = 1;\n"
  }
  ranks := strings.Fields(`description import remarks privateRemarks providesModule module license flow async private
    ignore memberof version file author deprecated since category example abstract augments constant default
    defaultValue external overload fires template typeParam function namespace borrows class extends member typedef
    type satisfies property callback this param yields returns throws internal see todo`)
  // A comment with an overload, a typedef and a callback has several groups.
  ranks = slices.DeleteFunc(ranks, func(tag string) bool {
    return tag == "overload" || tag == "typedef" || tag == "callback"
  })
  var forward, backward []string
  for _, tag := range ranks {
    forward = append(forward, "@"+tag+" text")
    backward = append([]string{"@" + tag + " text"}, backward...)
  }
  cases := []formatRuleCase{
    {name: "every rank", options: sorted, src: comment(backward...), want: comment(forward...)},
    {name: "option off", options: `{"sortTags":false}`, src: comment(backward...)},
    {
      name:    "one rank keeps its order",
      options: sorted,
      src:     comment("Text.", "", "@returns c", "@param b", "@custom one", "@param a", "@internal"),
      want:    comment("Text.", "", "@param b", "@param a", "@returns c", "@custom one", "@internal"),
    },
    {
      name:    "groups",
      options: sorted,
      src: comment("@property a", "@typedef {object} One", "", "@callback Two", "@returns r", "@see s", "@param p",
        "@typedef {object} Three", "@property b", "@deprecated"),
      want: comment("@property a", "@typedef {object} One", "", "@callback Two", "@param p", "@returns r", "@see s",
        "@typedef {object} Three", "@deprecated", "@property b"),
    },
    {
      name:    "overloads",
      options: sorted,
      src:     comment("@see s", "@overload", "@returns a", "@param b", "@overload", "@returns c", "@param d"),
      want:    comment("@see s", "@overload", "@param b", "@returns a", "@overload", "@param d", "@returns c"),
    },
    {
      name:    "a template with one group",
      options: sorted,
      src:     comment("@typedef {T[]} List", "@template T"),
      want:    comment("@template T", "@typedef {T[]} List"),
    },
    {
      name:    "lines of a tag",
      options: sorted,
      src:     comment("@returns first", "  second", "", "  third {@link x}", "", "@param a text", "@see end", ""),
      want:    comment("@param a text", "", "@returns first", "  second", "", "  third {@link x}", "@see end", ""),
    },
    {
      name:    "code",
      options: sorted,
      src: comment("@returns `@param no`", "@example", "@Component({})", "class A {}", "```ts", "@virtual", "class B {}", "```",
        "@param a", "~~~", "@see no", "~~~"),
      want: comment("@example", "@Component({})", "class A {}", "```ts", "@virtual", "class B {}", "```",
        "@param a", "~~~", "@see no", "~~~", "@returns `@param no`"),
    },
    {
      name:    "synonyms in one pass",
      options: `{"sortTags":true,"tagSynonyms":{"gives":"returns"}}`,
      src:     comment("About @arg names.", "@gives one", "@arg a", "@Returns two", "@param-in no tag of ours"),
      want:    comment("About @param names.", "@param a", "@returns one", "@Returns two", "@param-in no tag of ours"),
    },
    {
      name:    "first and last line",
      options: sorted,
      src:     "/** @returns sum\n    @param a text */\nexport const x = 1;\n",
      want:    "/** @param a text\n    @returns sum */\nexport const x = 1;\n",
    },
    {
      name:    "CRLF",
      options: sorted,
      src:     strings.ReplaceAll(comment("@returns b", "  c", "@param a"), "\n", "\r\n"),
      want:    strings.ReplaceAll(comment("@param a", "@returns b", "  c"), "\n", "\r\n"),
    },
    {name: "one line", options: sorted, src: "/** @returns a @param b */\nexport const x = 1;\n"},
    {name: "template among groups", options: sorted, src: comment("@typedef {T} A", "@template T", "@typedef {T} B", "@see s", "@property b")},
    {name: "lone backtick", options: sorted, src: comment("@returns a ` mark", "@param `b`")},
    {name: "open fence", options: sorted, src: comment("@returns a", "@param b", "```ts", "code")},
    {name: "starred line", options: sorted, src: "/**\n ** @returns a\n ** @param b\n */\nexport const x = 1;\n"},
    {name: "star at the end", options: sorted, src: "/** @returns a\n * @param *b**/\nexport const x = 1;\n"},
  }
  assertFormatRuleCases(t, "format/jsdoc", cases)
}
