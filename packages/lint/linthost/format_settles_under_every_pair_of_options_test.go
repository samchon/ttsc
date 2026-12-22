package linthost

import "testing"

// formatOption is one key of the format block with values that oppose each other.
type formatOption struct {
  key    string
  values []any
}

// TestFormatSettlesUnderEveryPairOfOptions verifies no two format rules undo each
// other, whatever two options say. A pair that does keeps the command writing
// until its pass limit and leaves the file half formatted.
//
//  1. List the values of every option that decides a layout.
//  2. Build option sets that together hold every pair of values.
//  3. Under each set, format every source of the syntax corpus, and format once
//     more what the set before it left, as a project does that changes its options.
//  4. Require that each format settles, that a second one changes nothing and that
//     no token, comment or node is lost.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command run every rule together, which is where one can undo another.
// @evidence contracts/testing.md#independent-expectations A settled text is its own expectation, and the scan and tree comparison of the corpus share nothing with the formatter.
// @evidence contracts/testing.md#distinguishing-cases The sets come from the values, so a value added here meets every other one. The syntax test owns more variants of each source under six fixed sets.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory.
func TestFormatSettlesUnderEveryPairOfOptions(t *testing.T) {
  runBesideOthers(t)
  separated := map[string]any{"order": []any{"<TYPES>", "", "<BUILTIN_MODULES>", "<THIRD_PARTY_MODULES>", "", "^[.]"}}
  sets := pairwiseFormatOptions([]formatOption{
    {"printWidth", []any{20, 40, 80}},
    {"tabWidth", []any{2, 4, 8}},
    {"trailingComma", []any{"all", "es5", "none"}},
    {"quoteProps", []any{"as-needed", "consistent", "preserve"}},
    {"sortImports", []any{false, true, separated}},
    {"sortExports", []any{false, true, separated}},
    {"useTabs", []any{false, true}},
    {"endOfLine", []any{"lf", "crlf"}},
    {"semi", []any{true, false}},
    {"singleQuote", []any{false, true}},
    {"arrowParens", []any{"always", "avoid"}},
    {"bracketSpacing", []any{true, false}},
  })
  for _, source := range formatSyntaxCorpus() {
    t.Run(source.name, func(t *testing.T) {
      t.Parallel()
      path := "/project/main" + source.ext
      previous := source.text
      for _, set := range sets {
        rules, err := parseExternalConfigStore(map[string]any{"format": set}, "/project")
        if err != nil {
          t.Fatal(err)
        }
        formatter := newMemoryFormatter(t, rules, "/project")
        sorts := set["sortImports"] != false || set["sortExports"] != false
        texts := []string{source.text}
        if previous != source.text {
          texts = append(texts, previous)
        }
        for _, text := range texts {
          before := parseSourceText(t, path, text)
          result := formatter.format(before)
          if result.unsettled != nil || result.corrupted != nil || len(result.failures) != 0 {
            t.Errorf("%v: unsettled=%+v corrupted=%+v failures=%s\nsource %q\ngot    %q",
              set, result.unsettled, result.corrupted, ruleFailureReport(result.failures), text, result.text)
            continue
          }
          after := parseSourceText(t, path, result.text)
          if change := syntaxChange(before, after, sorts); change != "" {
            t.Errorf("%v: %s\nsource %q\ngot    %q", set, change, text, result.text)
            continue
          }
          if again := formatter.format(after); again.text != result.text {
            t.Errorf("%v: a second format changed the text\nsource %q\nfirst  %q\nsecond %q",
              set, text, result.text, again.text)
          }
          previous = result.text
        }
      }
    })
  }
}

// pairwiseFormatOptions returns format blocks in which every two values of two
// different options stand together at least once. Each block starts from a pair
// that is still missing and gives the other options the values that add the most
// missing pairs.
func pairwiseFormatOptions(options []formatOption) []map[string]any {
  type pair struct{ left, leftValue, right, rightValue int }
  met := map[pair]bool{}
  pairOf := func(a, av, b, bv int) pair {
    if a > b {
      a, av, b, bv = b, bv, a, av
    }
    return pair{a, av, b, bv}
  }
  var sets []map[string]any
  complete := func(start pair) {
    chosen := map[int]int{start.left: start.leftValue, start.right: start.rightValue}
    for option := range options {
      if _, ok := chosen[option]; ok {
        continue
      }
      best, most := 0, -1
      for value := range options[option].values {
        missing := 0
        for other, otherValue := range chosen {
          if !met[pairOf(option, value, other, otherValue)] {
            missing++
          }
        }
        if missing > most {
          best, most = value, missing
        }
      }
      chosen[option] = best
    }
    set := map[string]any{}
    for option, value := range chosen {
      set[options[option].key] = options[option].values[value]
      for other, otherValue := range chosen {
        if other != option {
          met[pairOf(option, value, other, otherValue)] = true
        }
      }
    }
    sets = append(sets, set)
  }
  for left := range options {
    for right := left + 1; right < len(options); right++ {
      for leftValue := range options[left].values {
        for rightValue := range options[right].values {
          if start := (pair{left, leftValue, right, rightValue}); !met[start] {
            complete(start)
          }
        }
      }
    }
  }
  return sets
}
