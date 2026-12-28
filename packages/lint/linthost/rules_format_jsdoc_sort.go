package linthost

import (
  "cmp"
  "slices"
  "strings"
)

// jsdocTagRanks is the order of the tags in a comment, by lowercase name. A tag
// it does not name has the rank jsdocOtherTagRank.
//
// The order is TAGS_ORDER of prettier-plugin-jsdoc 1.8.0, with its synonyms, by
// Hossein Mohammadi under the MIT license. That plugin merges a `@description`
// into the text above the tags, so the tag comes first here.
// https://github.com/hosseinmd/prettier-plugin-jsdoc/blob/666338444c400a3f88cdbf84bf0b85128017cebe/src/roles.ts
var jsdocTagRanks = map[string]int{
  "description": -1, "desc": -1,
  "import":         0,
  "remarks":        1,
  "privateremarks": 2,
  "providesmodule": 3,
  "module":         4,
  "license":        5,
  "flow":           6,
  "async":          7,
  "private":        8,
  "ignore":         9, "hidden": 9,
  "memberof": 10,
  "version":  11,
  "file":     12, "fileoverview": 12, "overview": 12,
  "author":     13,
  "deprecated": 14,
  "since":      15,
  "category":   16,
  "example":    18, "examples": 18,
  "abstract": 19, "virtual": 19,
  "augments": 20,
  "constant": 21, "const": 21,
  "default":      22,
  "defaultvalue": 23,
  "external":     24, "host": 24,
  "overload": 25,
  "fires":    26, "emits": 26,
  "template":  27,
  "typeparam": 28,
  "function":  29, "func": 29, "method": 29,
  "namespace": 30,
  "borrows":   31,
  "class":     32, "constructor": 32,
  "extends": 33,
  "member":  34, "var": 34,
  "typedef":   35,
  "type":      36,
  "satisfies": 37,
  "property":  38, "prop": 38,
  "callback": 39,
  "this":     40,
  "param":    41, "arg": 41, "argument": 41, "params": 41,
  "yields": 42, "yield": 42,
  "returns": 43, "return": 43,
  "throws": 44, "exception": 44,
  "see":  46,
  "todo": 47,
}

const jsdocOtherTagRank = 45

// jsdocSection is a tag that leads a line, with every line up to the next one.
type jsdocSection struct {
  // tag is the lowercase canonical name.
  tag string
  // start is the position of the `@`. end excludes the line end behind the last
  // line with text, and the empty lines there.
  start, end int
}

// sortJSDocTags reports one edit that puts the tags of a block in order, and
// returns the renames that the edit does not contain. The edit applies its own
// renames, so one pass settles the block.
//
// Only the texts of the sections change places. What stands between them, the
// line starts and the empty lines, stays, and so does the text above the first.
func sortJSDocTags(ctx *Context, src string, block jsdocBlock, renames []TextEdit, synonyms map[string]string) []TextEdit {
  sections, ok := jsdocSections(src, block, synonyms)
  if !ok {
    return renames
  }
  order, ok := orderJSDocSections(sections)
  if !ok || slices.Equal(order, sections) {
    return renames
  }
  start, end := sections[0].start, sections[len(sections)-1].end
  var text strings.Builder
  // write copies a range of the source with the renames inside it.
  write := func(from, to int) {
    for _, rename := range renames {
      if from <= rename.Pos && rename.End <= to {
        text.WriteString(src[from:rename.Pos])
        text.WriteString(rename.Text)
        from = rename.End
      }
    }
    text.WriteString(src[from:to])
  }
  for i, section := range order {
    write(section.start, section.end)
    if i+1 < len(sections) {
      text.WriteString(src[sections[i].end:sections[i+1].start])
    }
  }
  ctx.ReportRangeFix(
    start,
    end,
    "JSDoc tags should be in canonical order.",
    TextEdit{Pos: start, End: end, Text: text.String()},
  )
  return slices.DeleteFunc(renames, func(rename TextEdit) bool {
    return start <= rename.Pos && rename.End <= end
  })
}

// jsdocSections returns the tags of a block that lead a line. ok is false when a
// section could not move without changing how the rest of the comment reads:
//
//   - A run of backticks without a partner, or an open fence, would pair with
//     the code of another section.
//   - A line that starts with several `*` leaves unknown where its text begins.
//   - A `*` before the end of the comment could belong to that end.
func jsdocSections(src string, block jsdocBlock, synonyms map[string]string) (sections []jsdocSection, ok bool) {
  for i := block.bodyStart; i < block.bodyEnd; i++ {
    if src[i] == '`' || src[i] == '~' {
      run := i
      for run < block.bodyEnd && src[run] == src[i] {
        run++
      }
      end := endOfMarkdownCode(src, block.bodyStart, i, block.bodyEnd)
      if end == run && src[i] == '`' || end == block.bodyEnd && end != run {
        return nil, false
      }
      i = end - 1
      continue
    }
    if src[i] != '@' || !leadsJSDocLine(src, block.bodyStart, i) {
      continue
    }
    end := i + 1
    for end < block.bodyEnd && isJSDocTagByte(src[end]) {
      end++
    }
    if end == i+1 {
      continue
    }
    name := src[i+1 : end]
    // A decorator in an example is code, and no JSDoc tag has a capital first.
    if name[0] <= 'Z' && len(sections) > 0 && jsdocTagRank(sections[len(sections)-1].tag) == jsdocTagRanks["example"] {
      continue
    }
    if end == block.bodyEnd || strings.ContainsRune(" \t\r\n{", rune(src[end])) {
      name = canonicalJSDocTag(name, synonyms)
    } else {
      // A longer name that starts like a tag, such as `@param-name`.
      name = ""
    }
    line := max(strings.LastIndexByte(src[:i], '\n')+1, block.bodyStart)
    if lead := strings.TrimSpace(src[line:i]); lead != "" && lead != "*" {
      return nil, false
    }
    if len(sections) > 0 {
      sections[len(sections)-1].end = trimJSDocLines(src, sections[len(sections)-1].start, i)
    }
    sections = append(sections, jsdocSection{tag: strings.ToLower(name), start: i})
    i = end - 1
  }
  if len(sections) == 0 {
    return nil, false
  }
  last := &sections[len(sections)-1]
  last.end = trimJSDocLines(src, last.start, block.bodyEnd)
  return sections, src[last.end-1] != '*' || strings.Contains(src[last.end:block.bodyEnd], "\n")
}

// trimJSDocLines returns the end of the text in src[start:end] without the lines
// behind it that hold at most a `*`.
func trimJSDocLines(src string, start, end int) int {
  for {
    line := strings.LastIndexByte(src[start:end], '\n')
    if line < 0 || strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(src[start+line:end]), "*")) != "" {
      return start + len(strings.TrimRight(src[start:end], " \t\r\n"))
    }
    end = start + line
  }
}

// orderJSDocSections returns the sections in canonical order. Tags of one rank
// keep theirs.
//
// A comment can describe several declarations. As in prettier-plugin-jsdoc, a
// `@typedef` or `@callback` behind the tags of another one opens a group, and no
// tag leaves its group. Two rules differ from the plugin, which would move tags
// to another declaration. An `@overload` opens a group as well, and the tag that
// opened a group stays its first. ok is false for a comment with several groups
// and a `@template`, whose declaration the groups do not tell.
func orderJSDocSections(sections []jsdocSection) (order []jsdocSection, ok bool) {
  order = slices.Clone(sections)
  groups, template := 1, false
  for start := 0; start < len(order); {
    end, declared := start, false
    for ; end < len(order); end++ {
      tag := order[end].tag
      head := tag == "typedef" || tag == "callback"
      if end > start && (tag == "overload" || head && declared) {
        groups++
        break
      }
      template = template || tag == "template"
      switch jsdocTagRank(tag) {
      case jsdocTagRanks["typedef"], jsdocTagRanks["callback"], jsdocTagRanks["overload"], jsdocTagRanks["type"],
        jsdocTagRanks["property"], jsdocTagRanks["param"], jsdocTagRanks["returns"], jsdocTagRanks["this"],
        jsdocTagRanks["yields"], jsdocTagRanks["throws"]:
        declared = true
      }
    }
    group := order[start:end]
    if start > 0 || group[0].tag == "overload" {
      group = group[1:]
    }
    slices.SortStableFunc(group, func(a, b jsdocSection) int {
      return cmp.Compare(jsdocTagRank(a.tag), jsdocTagRank(b.tag))
    })
    start = end
  }
  return order, groups == 1 || !template
}

// jsdocTagRank returns the rank of a lowercase tag name.
func jsdocTagRank(tag string) int {
  if rank, ok := jsdocTagRanks[tag]; ok {
    return rank
  }
  return jsdocOtherTagRank
}
