package linthost

import (
  "fmt"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFormatPreservesEverySyntax verifies formatting keeps every token and
// comment of every syntax and settles at once, because a formatter that loses
// one of them destroys source code.
//
//  1. Require the corpus to hold every kind of node the parser makes.
//  2. Take each source and each of its statements alone, and vary them: without
//     indentation, with CRLF, with words that touch the punctuation, and with a
//     comment in every gap or on every line.
//  3. Format each one under option sets that oppose each other, at widths from
//     one column to two hundred.
//  4. Require the same text units and the same tree, and a second format that
//     changes nothing.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command give every text, whose tokens, comments and tree are compared with those of its source.
// @evidence contracts/testing.md#independent-expectations The source itself is the expectation. The scan and the tree comparison belong to the test and share nothing with the formatter.
// @evidence contracts/testing.md#distinguishing-cases A node kind without a source fails the test, so new syntax cannot arrive unseen. The layout tables own what the text should look like; this one owns that nothing is lost.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory.
func TestFormatPreservesEverySyntax(t *testing.T) {
  runBesideOthers(t)
  options := []struct {
    name   string
    format map[string]any
    sorts  bool
  }{
    {name: "defaults", format: map[string]any{}},
    {name: "least punctuation", format: map[string]any{
      "semi": false, "singleQuote": true, "trailingComma": "none", "arrowParens": "avoid",
      "bracketSpacing": false, "quoteProps": "consistent", "printWidth": 40,
    }},
    {name: "narrow", format: map[string]any{"printWidth": 24, "trailingComma": "es5"}},
    {name: "one column", format: map[string]any{"printWidth": 1, "useTabs": true, "semi": false}},
    {name: "wide", format: map[string]any{
      "printWidth": 200, "tabWidth": 4, "endOfLine": "crlf", "quoteProps": "preserve",
    }},
    {name: "sorted", format: map[string]any{"sortImports": true, "sortExports": true}, sorts: true},
  }
  sources := formatSyntaxCorpus()
  t.Run("corpus", func(t *testing.T) { requireEveryNodeKind(t, sources) })
  for _, source := range sources {
    t.Run(source.name, func(t *testing.T) {
      t.Parallel()
      path := "/project/main" + source.ext
      var texts []string
      for _, piece := range syntaxPieces(t, source) {
        texts = append(texts, syntaxVariants(t, source.ext, piece)...)
      }
      for _, option := range options {
        rules, err := parseExternalConfigStore(map[string]any{"format": option.format}, "/project")
        if err != nil {
          t.Fatal(err)
        }
        formatter := newMemoryFormatter(t, rules, "/project")
        for _, text := range texts {
          before := parseSourceText(t, path, text)
          if len(before.Diagnostics()) != 0 {
            t.Fatalf("a variant has a syntax error: %q", text)
          }
          result := formatter.format(before)
          if result.unsettled != nil || result.corrupted != nil || len(result.failures) != 0 {
            t.Errorf("%s: unsettled=%+v corrupted=%+v failures=%s\nsource %q\ngot    %q",
              option.name, result.unsettled, result.corrupted, ruleFailureReport(result.failures), text, result.text)
            continue
          }
          after := parseSourceText(t, path, result.text)
          if change := syntaxChange(before, after, option.sorts); change != "" {
            t.Errorf("%s: %s\nsource %q\ngot    %q", option.name, change, text, result.text)
            continue
          }
          if again := formatter.format(after); again.text != result.text {
            t.Errorf("%s: a second format changed the text\nsource %q\nfirst  %q\nsecond %q",
              option.name, text, result.text, again.text)
          }
        }
      }
    })
  }
}

// syntaxVariants returns text with other layouts and other comments, each valid
// syntax with the same tokens. JSX text would take in the comments and lose its
// spaces, so a TSX source only gets other line starts and ends.
func syntaxVariants(t *testing.T, ext, text string) []string {
  t.Helper()
  lines := strings.Split(text, "\n")
  for i := range lines {
    lines[i] = strings.TrimLeft(lines[i], " ")
  }
  variants := []string{text, strings.Join(lines, "\n"), strings.ReplaceAll(text, "\n", "\r\n")}
  if ext == ".tsx" {
    return variants
  }
  var gaps, ends, tight strings.Builder
  last := 0
  for i, unit := range syntaxUnits(parseSourceText(t, "/project/main"+ext, text)) {
    space := text[last:unit.start]
    gap, end, touch := space, space, space
    if last > 0 && space != "" {
      gap = fmt.Sprintf("%s/* gap %d */ ", space, i)
      if strings.Contains(space, "\n") {
        end = fmt.Sprintf(" // end %d%s", i, space)
      } else if isSyntaxWord(text[last-1]) != isSyntaxWord(text[unit.start]) {
        // Two words need the space, and two operators could become another one.
        touch = ""
      }
    }
    gaps.WriteString(gap + text[unit.start:unit.end])
    ends.WriteString(end + text[unit.start:unit.end])
    tight.WriteString(touch + text[unit.start:unit.end])
    last = unit.end
  }
  return append(variants, gaps.String()+text[last:], ends.String()+text[last:], tight.String()+text[last:])
}

// requireEveryNodeKind fails for each kind of node that no source of the corpus
// holds.
func requireEveryNodeKind(t *testing.T, sources []syntaxSource) {
  t.Helper()
  held := map[shimast.Kind]bool{shimast.KindSourceFile: true}
  for _, source := range sources {
    var walk func(*shimast.Node) bool
    walk = func(node *shimast.Node) bool {
      held[node.Kind] = true
      node.ForEachChild(walk)
      return false
    }
    parseSourceText(t, "/project/main"+source.ext, source.text).AsNode().ForEachChild(walk)
  }
  for _, kind := range []shimast.Kind{
    // A declaration that only has an error, and nodes that only a transformer
    // or a language service makes.
    shimast.KindMissingDeclaration, shimast.KindSyntheticExpression, shimast.KindSyntaxList,
    shimast.KindNotEmittedStatement, shimast.KindPartiallyEmittedExpression,
    shimast.KindSyntheticReferenceExpression, shimast.KindNotEmittedTypeElement,
  } {
    held[kind] = true
  }
  for kind := shimast.KindFirstNode; kind < shimast.KindCount; kind++ {
    // JSDoc hangs beside the tree, inside comments that count as text.
    if !held[kind] && (kind < shimast.KindFirstJSDocNode || kind > shimast.KindLastJSDocNode) {
      t.Errorf("no source holds a %s", kind)
    }
  }
}
