package linthost

import (
  "encoding/json"
  "fmt"
  "maps"
  "slices"
  "strings"
  "testing"
)

// TestBuiltInRulesSurviveIncompleteSource verifies no built-in rule panics on a
// tree the parser had to repair, because an editor lints a file while it is
// being typed.
//
// A rule reads the children of a node without asking whether the parser made
// them. Which ones it always makes is the parser's answer, so every rule is
// asked about the trees it really returns.
//
//  1. Take every source of the lint corpus whole, cut in half and as JavaScript,
//     and drop each token of every statement in the syntax corpus. Cut the
//     statements off before each token and inside of literals, and add tokens
//     without an end.
//  2. Lint all of them in one Program with every built-in rule enabled, those of
//     the formatter at a width that few lines fit and those that do nothing
//     without options with some.
//  3. Require no recovered panic, and enough texts with and without an error.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs each rule with the options that the corpus or this case gives it over parsed and bound files, with the checkers it asks for. A panic of a rule reaches the findings as an engine failure.
// @evidence contracts/testing.md#independent-expectations No rule may panic, whatever it reports. The parser decides which texts hold an error.
// @evidence contracts/testing.md#distinguishing-cases Each kind of syntax loses every one of its tokens once, which leaves out each child a rule can read. A token that ends too early has a text its kind never has otherwise, such as `1e`. JavaScript gives the same syntax other nodes. What a rule reports on whole sources belongs to TestLintFixtureCorpus.
// @evidence contracts/testing.md#execution-ownership One Go case owns every text. The project stays in memory.
func TestBuiltInRulesSurviveIncompleteSource(t *testing.T) {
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
  // The corpus holds no project with elements, without which these rules return
  // at once. Each kind of text is an element here, and none may use another.
  elements := []map[string]any{}
  for _, folder := range []string{"whole", "cut", "script", "token", "unfinished"} {
    elements = append(elements, map[string]any{"type": folder, "pattern": folder + "/**", "entry": "index.ts", "private": "**"})
  }
  for _, name := range []string{"element-types", "external", "entry-point", "no-private", "no-unknown"} {
    rules["boundaries/"+name] = []any{"error", map[string]any{"elements": elements, "default": "disallow", "disallow": "**"}}
  }
  rules["boundaries/dependencies"] = []any{"error", map[string]any{
    "elements": elements, "checkAllOrigins": true, "checkUnknownLocals": true, "checkInternals": true,
  }}
  files := map[string]string{}
  for index, entry := range corpus {
    for rule := range entry.Options {
      rules[rule] = entry.Rules[rule]
    }
    whole, cut, script := fmt.Sprintf("whole/%d/", index), fmt.Sprintf("cut/%d/", index), fmt.Sprintf("script/%d/", index)
    files[whole+entry.SourcePath] = entry.Source
    files[cut+entry.SourcePath] = entry.Source[:len(entry.Source)/2]
    suffix := corpusTypeScriptSuffixOf(entry.SourcePath)
    if !strings.HasPrefix(suffix, ".d.") {
      files[script+strings.TrimSuffix(entry.SourcePath, suffix)+strings.Replace(suffix, "ts", "js", 1)] = entry.Source
    }
    for name, source := range entry.Companions {
      files[whole+name], files[cut+name] = source, source
    }
  }
  for _, source := range formatSyntaxCorpus() {
    pieces := syntaxPieces(t, source)
    if len(pieces) > 1 {
      pieces = pieces[1:]
    }
    for _, piece := range pieces {
      for _, text := range brokenTexts(t, "/project/main"+source.ext, piece) {
        files[fmt.Sprintf("token/%d%s", len(files), source.ext)] = text
      }
    }
  }
  for _, ext := range []string{".ts", ".tsx", ".js"} {
    for index, text := range unfinishedTokens(ext) {
      files[fmt.Sprintf("unfinished/%d%s", index, ext)] = text
    }
  }
  // Each file is a module, so that the globals of one are not those of another.
  project, err := json.Marshal(map[string]any{
    "files": slices.Sorted(maps.Keys(files)),
    "compilerOptions": map[string]any{
      "allowJs": true, "jsx": "preserve", "module": "esnext", "moduleDetection": "force", "noEmit": true, "strict": true, "target": "ES2022",
    },
  })
  if err != nil {
    t.Fatal(err)
  }
  files["tsconfig.json"] = string(project)

  root := memoryProjectRoot(t)
  // The narrow width sends the format rules into every layout they have.
  format := map[string]any{"severity": "error", "printWidth": 20, "semi": false, "sortImports": true, "sortExports": true}
  store, err := parseExternalConfigStore(map[string]any{"rules": rules, "format": format}, root)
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

  broken, valid := 0, 0
  for _, file := range prog.userSourceFiles() {
    if len(file.Diagnostics()) != 0 {
      broken++
    } else {
      valid++
    }
  }
  if broken < 1000 || valid < 1000 {
    t.Errorf("%d broken and %d valid files do not cover the corpora", broken, valid)
  }
  // One rule can fail for several reasons with one message, so the place of each
  // failure is printed. A rule that fails on every file would fill the log.
  const printed = 20
  failures := map[string]int{}
  for _, finding := range prog.runLintCycle(engine) {
    if !finding.engineFailure {
      continue
    }
    if failures[finding.Rule]++; failures[finding.Rule] > printed {
      continue
    }
    text := finding.File.Text()
    t.Errorf("%s at %d of %s: %s\nsource %.300q", finding.Rule, finding.Pos, finding.File.FileName(), finding.Message, text[max(0, min(finding.Pos, len(text))-100):])
  }
  for rule, count := range failures {
    if count > printed {
      t.Errorf("%s fails on %d files, of which %d are printed", rule, count, printed)
    }
  }
}
