package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
)

// fixBatch is what one pass of a command over a project does to one file.
type fixBatch struct {
  file          *shimast.SourceFile
  lint, formats []*Finding
  // chosen holds the findings whose edits the pass applies.
  chosen    []*Finding
  corrupted *corruptedFormat
}

// fixesOfPass returns the findings whose edits a pass of the fix command, or of
// a format command with a contributor's rule, applies, and the files whose
// format edits it refused.
//
// A lint fix may change what a file says and a format may not, so the two are
// never applied together: the format of a file waits until its lint fixes are
// done, and is then compared with the text it started from. A refused file keeps
// that text, which gives the same refusal in every later pass and settles.
func fixesOfPass(findings []*Finding, workers int) ([]*Finding, []corruptedFormat) {
  var batches []*fixBatch
  byFile := map[*shimast.SourceFile]*fixBatch{}
  for _, finding := range findings {
    if finding == nil || finding.File == nil || len(finding.Fix) == 0 {
      continue
    }
    batch := byFile[finding.File]
    if batch == nil {
      batch = &fixBatch{file: finding.File}
      byFile[finding.File] = batch
      batches = append(batches, batch)
    }
    if finding.IsFormat {
      batch.formats = append(batch.formats, finding)
    } else {
      batch.lint = append(batch.lint, finding)
    }
  }
  runWorkers(workers, len(batches), func(i int) { batches[i].choose() })

  var chosen []*Finding
  var refused []corruptedFormat
  for _, batch := range batches {
    chosen = append(chosen, batch.chosen...)
    if batch.corrupted != nil {
      refused = append(refused, *batch.corrupted)
    }
  }
  return chosen, refused
}

// choose takes the lint fixes when they change the file, and else the format
// edits unless they damage it.
func (b *fixBatch) choose() {
  text := b.file.Text()
  if _, applied := applyFindingFixesToText(text, b.lint); applied > 0 {
    b.chosen = b.lint
    return
  }
  rules := map[string]struct{}{}
  next := applySelectedTextEdits(text, selectTextEditGroups(text, b.formats, rules))
  if next == text {
    return
  }
  if damage := formatDamage(b.file, next, rules); damage != "" {
    b.corrupted = &corruptedFormat{path: string(b.file.FileName()), damage: damage, rules: sortedKeys(rules)}
    return
  }
  b.chosen = b.formats
}

// formatDamage says what the edits of the named rules did to before beyond the
// layout, or returns "". A contributor's format rule may change more than that,
// but it may not break the syntax.
func formatDamage(before *shimast.SourceFile, text string, rules map[string]struct{}) string {
  after := shimparser.ParseSourceFile(before.ParseOptions(), text, before.ScriptKind)
  if len(after.Diagnostics()) > 0 {
    return brokenSyntax
  }
  for name := range rules {
    if !isBuiltInFileRule(name, registered.rules[name]) {
      return ""
    }
  }
  if change := syntaxChange(before, after, rules); change != "" {
    return changedContent + change
  }
  return ""
}
