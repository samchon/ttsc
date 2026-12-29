package linthost

import (
  "strings"
  "testing"
)

// TestPrintEngineRendersDocuments verifies the bytes Print writes for every
// kind of document, and what each option changes about them.
//
//  1. Print separators, alternatives and fills within a width that fits and one
//     that does not, also when only the text behind a group exceeds it. A comma
//     there once stood one column past the width (#2953).
//  2. Print line breaks below an indentation, an alignment and neither.
//  3. Print with tabs, CRLF, a starting column and options left out.
//
// @evidence contracts/testing.md#behavioral-verification The whole text Print returns is compared, which is what the format rule writes.
// @evidence contracts/testing.md#independent-expectations The texts follow from the documented layout of each kind and are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases Eighty columns fit and eighty-one break, an alternative that fits wins over a shorter one behind it, and an alignment replaces the indentation an indent adds to.
// @evidence contracts/testing.md#execution-ownership The documents are built and printed in this process, without a source, disk or child process.
func TestPrintEngineRendersDocuments(t *testing.T) {
  pair := Group(Text("foo"), Line(), Text("bar"))
  forced := Group(Text("a"), Line(), Text("b"))
  forced.Break = true
  wide := func(count int) Doc { return Group(Text(strings.Repeat("a", count)), Line(), Text("b")) }
  indented := Indent(3, Hardline(), Text("x"))
  for _, c := range []struct {
    name    string
    doc     Doc
    options PrintOptions
    want    string
  }{
    {name: "nothing", doc: Concat(), want: ""},
    {name: "text", doc: Text("foo, bar 한글"), want: "foo, bar 한글"},
    {name: "fitting line", doc: pair, want: "foo bar"},
    {name: "broken line", doc: pair, options: PrintOptions{PrintWidth: 6}, want: "foo\nbar"},
    {name: "fitting softline", doc: Group(Text("["), Softline(), Text("a"), Text("]")), want: "[a]"},
    {name: "broken softline", doc: Group(Text("["), Softline(), Text("ab"), Softline(), Text("]")), options: PrintOptions{PrintWidth: 3}, want: "[\nab\n]"},
    {name: "forced group", doc: forced, want: "a\nb"},
    {name: "hardline", doc: Group(Text("foo"), Hardline(), Text("bar")), want: "foo\nbar"},
    {name: "text of several lines", doc: Group(Text("a\nb"), Line(), Text("c")), want: "a\nb\nc"},
    {name: "column behind a text of several lines", doc: Concat(Text("cc"), Text("aaaa\nb"), pair), options: PrintOptions{PrintWidth: 8}, want: "ccaaaa\nbfoo bar"},
    {name: "column behind a wide text", doc: Concat(Text("한글"), pair), options: PrintOptions{PrintWidth: 11}, want: "한글foo bar"},
    {name: "column behind a flat line", doc: Concat(pair, pair), options: PrintOptions{PrintWidth: 13}, want: "foo barfoo\nbar"},
    {name: "comma that fits behind a group", doc: Concat(pair, Text(","), Hardline(), Text("x")), options: PrintOptions{PrintWidth: 8}, want: "foo bar,\nx"},
    {name: "comma past the width behind a group", doc: Concat(pair, Text(","), Hardline(), Text("x")), options: PrintOptions{PrintWidth: 7}, want: "foo\nbar,\nx"},
    {name: "softline behind a group", doc: Concat(pair, Softline(), Text("wide")), options: PrintOptions{PrintWidth: 7}, want: "foo bar\nwide"},
    {name: "alternative past the width behind a group", doc: Concat(pair, IfBreak(Text(","), Text(""))), options: PrintOptions{PrintWidth: 7}, want: "foo\nbar,"},
    {name: "text of several lines behind a group", doc: Concat(pair, Text("!\nlong text")), options: PrintOptions{PrintWidth: 8}, want: "foo bar!\nlong text"},
    {name: "options behind a group", doc: Concat(pair, ConditionalGroup(Text(" wide"), Concat(Text("("), Hardline(), Text(")")))), options: PrintOptions{PrintWidth: 8}, want: "foo bar(\n)"},

    {name: "flat alternative", doc: Group(Text("a"), Line(), Text("b"), IfBreak(Text("!"), Text("~"))), want: "a b~"},
    {name: "broken alternative", doc: Group(Text("a"), Line(), Text("b"), IfBreak(Text("!"), Text("~"))), options: PrintOptions{PrintWidth: 3}, want: "a\nb!"},
    {name: "no option", doc: ConditionalGroup(), want: ""},
    {name: "first fitting option", doc: ConditionalGroup(Text("too-wide"), Text("first"), Text("x"), Text("last")), options: PrintOptions{PrintWidth: 5}, want: "first"},
    {name: "last option", doc: ConditionalGroup(Text("too-wide"), Text("wider-still")), options: PrintOptions{PrintWidth: 5}, want: "wider-still"},
    {name: "option that leaves no room for a semicolon", doc: Concat(ConditionalGroup(Text("abcd"), Text("ab")), Text(";")), options: PrintOptions{PrintWidth: 4}, want: "ab;"},
    {name: "packed fill", doc: Fill(Text("1,"), Line(), Text("2,"), Line(), Text("3")), options: PrintOptions{PrintWidth: 5}, want: "1, 2,\n3"},
    {name: "fill over the width", doc: Fill(Text("aaaaaa,"), Line(), Text("b,"), Line(), Text("c")), options: PrintOptions{PrintWidth: 5}, want: "aaaaaa,\nb, c"},
    {name: "flat content before a broken separator", doc: Fill(IfBreak(Text("!"), Text("~")), Line(), Text("bbbb")), options: PrintOptions{PrintWidth: 5}, want: "~\nbbbb"},

    {name: "indentation", doc: Indent(2, Hardline(), Text("a"), Indent(3, Hardline(), Text("b")), Hardline(), Text("c")), want: "\n  a\n     b\n  c"},
    {name: "line without indentation", doc: Indent(4, Text("a"), Literalline(), Text("b")), want: "a\nb"},
    {name: "alignment", doc: Concat(Text("prefix("), Align(Hardline(), Text("x")), Text(")")), options: PrintOptions{BaseIndent: 3}, want: "prefix(\n       x)"},
    {name: "indentation of a flat group", doc: Concat(Text("pre"), Group(Indent(4, Align(Text("foo"), Line(), Text("bar"))))), options: PrintOptions{PrintWidth: 10, BaseIndent: 4}, want: "prefoo bar"},

    {name: "tabs", doc: indented, options: PrintOptions{TabWidth: 3, UseTabs: true}, want: "\n\tx"},
    {name: "tabs and a rest", doc: indented, options: PrintOptions{UseTabs: true}, want: "\n\t x"},
    {name: "spaces", doc: indented, want: "\n   x"},
    {name: "CRLF", doc: Group(Text("a"), Hardline(), Text("b"), Literalline(), Text("c")), options: PrintOptions{EndOfLine: "crlf"}, want: "a\r\nb\r\nc"},
    {name: "starting column", doc: pair, options: PrintOptions{PrintWidth: 10, StartingColumn: 4, BaseIndent: 2}, want: "foo\n  bar"},
    {name: "fitting starting column", doc: pair, options: PrintOptions{PrintWidth: 10, StartingColumn: 3, BaseIndent: 2}, want: "foo bar"},
    {name: "eighty columns", doc: wide(78), want: strings.Repeat("a", 78) + " b"},
    {name: "eighty-one columns", doc: wide(79), want: strings.Repeat("a", 79) + "\nb"},
    {name: "negative sizes", doc: Concat(wide(79), indented), options: PrintOptions{PrintWidth: -1, TabWidth: -1, UseTabs: true}, want: strings.Repeat("a", 79) + "\nb\n\t x"},
  } {
    if got := Print(c.doc, c.options); got != c.want {
      t.Errorf("%s:\nwant %q\ngot  %q", c.name, c.want, got)
    }
  }
}
