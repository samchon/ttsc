package linthost

import (
  "encoding/json"
  "strings"
)

// formatLayout is what the `format` block says about the lines that a format rule
// writes: their width, their indentation, and the commas and spaces of a list.
//
// Every layout rule reads the same one, because the rules work on each other's
// output. One that broke at another width, or wrote a comma that
// `format/trailing-comma` removes, would undo the work of the others on every
// pass. The config layer copies into the payload of a rule only the keys that the
// rule uses (see expandFormatBlock), and a missing key means its default.
type formatLayout struct {
  PrintOptions
  // eol is the line break that a rule writes.
  eol string
}

// indent returns the blanks in front of a line that stands `depth` levels deep.
func (l formatLayout) indent(depth int) string {
  if depth <= 0 {
    return ""
  }
  if l.UseTabs {
    return strings.Repeat("\t", depth)
  }
  return strings.Repeat(" ", depth*l.TabWidth)
}

var formatLayouts = newRuleOptionsCache(func(raw json.RawMessage) (formatLayout, error) {
  options := DefaultPrintOptions()
  keys := struct {
    PrintWidth     int    `json:"printWidth"`
    TabWidth       int    `json:"tabWidth"`
    UseTabs        bool   `json:"useTabs"`
    EndOfLine      string `json:"endOfLine"`
    TrailingComma  string `json:"trailingComma"`
    BracketSpacing bool   `json:"bracketSpacing"`
  }{options.PrintWidth, options.TabWidth, options.UseTabs, options.EndOfLine, options.TrailingComma, !options.TightBraces}
  if len(raw) > 0 {
    if err := json.Unmarshal(raw, &keys); err != nil {
      return formatLayout{options, lineBreakNamed(options.EndOfLine)}, err
    }
  }
  if keys.PrintWidth > 0 {
    options.PrintWidth = keys.PrintWidth
  }
  if keys.TabWidth > 0 {
    options.TabWidth = keys.TabWidth
  }
  options.UseTabs, options.EndOfLine = keys.UseTabs, keys.EndOfLine
  options.TrailingComma, options.TightBraces = keys.TrailingComma, !keys.BracketSpacing
  return formatLayout{options, lineBreakNamed(options.EndOfLine)}, nil
})

// loadFormatLayout returns the layout that the options of a format rule describe.
func loadFormatLayout(ctx *Context) formatLayout {
  layout, _ := formatLayouts.getForContext(ctx)
  return layout
}

// lineBreakNamed returns the line break that an `endOfLine` names: `\r\n` for
// "crlf", and `\n` for "lf" or no name.
func lineBreakNamed(endOfLine string) string {
  if endOfLine == "crlf" {
    return "\r\n"
  }
  return "\n"
}
