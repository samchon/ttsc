package evidence

import "testing"

/**
 * Verifies the line grammar of headings, anchors, list markers and fences.
 *
 * Every Markdown and documentation reader of the package stands on these four
 * decisions, and each of them turns on one column or one character.
 *
 * 1. Read lines on both sides of each boundary.
 * 2. Compare the depth and title, the anchor, the marker and the fence.
 *
 * @evidence contracts/testing.md#behavioral-verification markdownHeading, markdownHeadingIdentity, markdownListMarker and markdownFence are called on one line each, and their complete answers are compared.
 * @evidence contracts/testing.md#independent-expectations The headings, markers and fences follow CommonMark, and the anchors follow the published slug rule: letters, numbers and underscores stay, and each run of spaces and hyphens is one hyphen.
 * @evidence contracts/testing.md#distinguishing-cases Three columns differ from four, six hashes from seven and three fence characters from two. A closing run needs a space before it. An explicit anchor stands only at the end of the title and starts with a letter or number.
 * @evidence contracts/testing.md#execution-ownership TestMarkdownReadsALineByItsOpeningColumns is a Go unit entry over literal lines.
 */
func TestMarkdownReadsALineByItsOpeningColumns(t *testing.T) {
  for line, want := range map[string]struct {
    level int
    title string
  }{
    "# A":          {1, "A"},
    "   ### A":     {3, "A"},
    "    # A":      {0, ""},
    "###### A":     {6, "A"},
    "####### A":    {0, ""},
    "#A":           {0, ""},
    "#\tA":         {1, "A"},
    "# A ##":       {1, "A"},
    "# A\t#":       {1, "A"},
    "# A##":        {1, "A##"},
    "# A {#b} ##":  {1, "A {#b}"},
    "":             {0, ""},
    "   ":          {0, ""},
    "A # B":        {0, ""},
  } {
    if level, title, found := markdownHeading(line); level != want.level || title != want.title || found != (want.level != 0) {
      t.Errorf("markdownHeading(%q) = %d, %q, %t", line, level, title, found)
    }
  }
  for _, empty := range []string{"#", "# ", "# ##", "#  #"} {
    if level, title, found := markdownHeading(empty); level != 1 || title != "" || !found {
      t.Errorf("markdownHeading(%q) = %d, %q, %t, want an empty heading", empty, level, title, found)
    }
  }
  for title, want := range map[string][2]string{
    "Title {#x.y:z-1_}":  {"Title", "x.y:z-1_"},
    "{#x}":               {"", "x"},
    "Title {#x} more":    {"Title {#x} more", "title-x-more"},
    "Title {#-x}":        {"Title {#-x}", "title-x"},
    "-A - B-":            {"-A - B-", "a-b"},
    "v2.0 \u2163":        {"v2.0 \u2163", "v20-\u2173"},
    "!?":                 {"!?", ""},
  } {
    if clean, anchor := markdownHeadingIdentity(title); clean != want[0] || anchor != want[1] {
      t.Errorf("markdownHeadingIdentity(%q) = %q, %q, want %q", title, clean, anchor, want)
    }
  }
  for line, want := range map[string]int{
    "- a": 2, "* a": 2, "+ a": 2, "1. a": 3, "12) a": 4,
    "-a": 0, "-": 0, "1.a": 0, "1.": 0, "1": 0, "1- a": 0, "a. b": 0, "": 0,
  } {
    if length := markdownListMarker(line); length != want {
      t.Errorf("markdownListMarker(%q) = %d, want %d", line, length, want)
    }
  }
  for line, want := range map[string]struct {
    marker    rune
    length    int
    remainder string
  }{
    "```":       {'`', 3, ""},
    "   ````":   {'`', 4, ""},
    "~~~ md":    {'~', 3, " md"},
    "~~~ a`b":   {'~', 3, " a`b"},
    "``` a`b":   {},
    "``":        {},
    "~~":        {},
    "    ```":   {},
    "``~":       {},
    "---":       {},
  } {
    marker, length, remainder, found := markdownFence(line)
    if marker != want.marker || length != want.length || remainder != want.remainder || found != (want.length != 0) {
      t.Errorf("markdownFence(%q) = %q, %d, %q, %t", line, marker, length, remainder, found)
    }
  }
}
