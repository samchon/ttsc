package linthost

import (
  "encoding/json"
  "fmt"
  "maps"
  "slices"
  "strings"
  "testing"
)

// TestRuleFixesKeepTheLineBreaksOfAFile verifies that a fix or a suggestion of a
// built-in rule writes the line breaks that the file has.
//
// A rule that writes `\n` leaves a file on Windows with two kinds of breaks. Its
// own unit rarely sees that, because the sources of the units end their lines
// with `\n`.
//
//  1. Take every source of the lint corpus, and one for each rule whose fix
//     breaks a line only in a form that the corpus lacks.
//  2. Lint each with `\n` and with `\r\n` in one Program.
//  3. Require the same findings, and of each fix and suggestion the same text
//     apart from the line breaks.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs every rule with the options the corpus gives it and the checkers it asks for, and the fixer applies the edits of each finding.
// @evidence contracts/testing.md#independent-expectations ECMAScript reads both line breaks alike, so the result for one text decides that for the other. No rule's output is written down here.
// @evidence contracts/testing.md#distinguishing-cases The two texts of a pair differ in nothing but their line breaks, and each edit is applied alone, so that no other one hides it.
// @evidence contracts/testing.md#execution-ownership One Go case owns every text. The project stays in memory.
func TestRuleFixesKeepTheLineBreaksOfAFile(t *testing.T) {
  runBesideOthers(t)
  corpus, err := loadLintCorpus(lintCorpusRoot)
  if err != nil {
    t.Fatal(err)
  }
  rules := map[string]any{}
  for name, rule := range registered.rules {
    if isBuiltInFileRule(name, rule) && !isFormatRuleName(name) {
      rules[name] = "error"
    }
  }
  toCRLF := func(text string) string {
    return strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\n", "\r\n")
  }
  files, names := map[string]string{}, []string{}
  add := func(name, source string) {
    files["lf/"+name] = strings.ReplaceAll(source, "\r\n", "\n")
    files["crlf/"+name] = toCRLF(source)
    names = append(names, name)
  }
  for index, entry := range corpus {
    for rule := range entry.Options {
      rules[rule] = entry.Rules[rule]
    }
    add(fmt.Sprintf("%d/%s", index, entry.SourcePath), entry.Source)
    for name, source := range entry.Companions {
      files[fmt.Sprintf("lf/%d/%s", index, name)] = source
      files[fmt.Sprintf("crlf/%d/%s", index, name)] = source
    }
  }
  // The comment ends its line behind the constructor too.
  add("comment.ts", "export const a: // why\n  Map<string, number> = new Map();\n")
  // The new statement stands below the one that keeps another name.
  add("list.ts", "import { a } from 'e';\nconst b = 1;\nexport { a, b };\n")

  project, err := json.Marshal(map[string]any{
    "files": slices.Sorted(maps.Keys(files)),
    "compilerOptions": map[string]any{
      "jsx": "preserve", "module": "esnext", "moduleDetection": "force", "noEmit": true, "strict": true, "target": "ES2022",
    },
  })
  if err != nil {
    t.Fatal(err)
  }
  files["tsconfig.json"] = string(project)
  root := memoryProjectRoot(t)
  store, err := parseExternalConfigStore(map[string]any{"rules": rules}, root)
  if err != nil {
    t.Fatal(err)
  }
  engine := NewEngineWithResolver(store)
  if err := engine.ConfigError(); err != nil {
    t.Fatal(err)
  }
  engine.SetCurrentDirectory(root)
  prog, diagnostics, err := loadMemoryProgram(t, root, files, loadProgramOptions{
    checkers: 4, forceNoEmit: true, needsRuleChecker: engine.NeedsTypeChecker(),
  })
  if err != nil || prog == nil {
    t.Fatalf("no program: %v %v", err, diagnostics)
  }
  defer prog.close()

  // results holds what each edit of a rule makes of a file, by the end of the
  // file's path.
  results := map[string]map[string][]string{}
  fixed := 0
  for _, finding := range prog.runLintCycle(engine) {
    if finding.File == nil {
      continue
    }
    _, name, _ := strings.Cut(string(finding.File.FileName()), "/ttsc-memory-project/")
    groups := [][]TextEdit{finding.Fix}
    for _, suggestion := range finding.Suggestions {
      groups = append(groups, suggestion.Edits)
    }
    if results[name] == nil {
      results[name] = map[string][]string{}
    }
    for _, edits := range groups {
      text, applied := applyFindingFixesToText(finding.File.Text(), []*Finding{{Fix: edits}})
      fixed += applied
      results[name][finding.Rule] = append(results[name][finding.Rule], text)
    }
  }
  if fixed < 100 {
    t.Errorf("%d applied edits do not cover the fixes of the rules", fixed)
  }
  for _, name := range []string{"lf/comment.ts", "lf/list.ts"} {
    if len(results[name]) == 0 {
      t.Errorf("%s has no finding", name)
    }
  }
  for _, name := range names {
    lf, crlf := results["lf/"+name], results["crlf/"+name]
    for _, rule := range slices.Sorted(maps.Keys(rules)) {
      if len(lf[rule]) != len(crlf[rule]) {
        t.Errorf("%s on %s gives %d results with \\n and %d with \\r\\n", rule, name, len(lf[rule]), len(crlf[rule]))
        continue
      }
      for index, text := range lf[rule] {
        if want, got := toCRLF(text), crlf[rule][index]; got != want {
          at := 0
          for at < min(len(got), len(want)) && got[at] == want[at] {
            at++
          }
          t.Errorf("%s on %s writes %.80q where %.80q is due", rule, name, got[at:], want[at:])
        }
      }
    }
  }
}
