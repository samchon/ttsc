package linthost

import (
  "maps"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// TestEveryRuleAsksTheScopesForAName verifies that no rule takes the text of a
// name for the global of that name.
//
// Each rule brings a corpus file it reports. When another spelling of a name
// silences the rule there, the rule depends on that name. A local declaration of
// the name must then silence it as well, because the name reads another value. A
// new rule is held to this by the corpus file it needs anyway.
//
//  1. Find the names that a corpus file reads and does not declare.
//  2. Lint the file as it is, with the name respelled, and with the name
//     declared in front.
//  3. Require that the declared name leaves no more findings than the respelled
//     one. The rules that follow a name by design are listed with their reason.
//
// @evidence contracts/testing.md#behavioral-verification The production engine runs each rule with the options of its corpus file on three parsed texts.
// @evidence contracts/testing.md#independent-expectations The expectation compares two runs in which the name reads a value the file does not know, so it follows from the scopes of ECMAScript and not from a rule's code.
// @evidence contracts/testing.md#distinguishing-cases The respelled run tells a rule about the name from one that meets it by chance, and the declared run tells the scopes from the text.
// @evidence contracts/testing.md#execution-ownership Every text is parsed and linted in the lint Go process without a Program. Rules that need a checker ask it for the symbol and are left out.
func TestEveryRuleAsksTheScopesForAName(t *testing.T) {
  runBesideOthers(t)
  // The name decides here on purpose. An empty prefix holds for every rule, and
  // an empty name for every name the rule reads.
  byName := []struct{ prefix, name string }{
    // Each function has its own, which no declaration around it hides.
    {"", "arguments"},
    // Strict code cannot declare it.
    {"no-eval", "eval"},
    // Every loader is called so, also the one that createRequire makes.
    {"", "require"},
    // A scope that gives it another value is a finding of its own rule.
    {"", "undefined"},
    // Bluebird and others are imported by this name and make promises too.
    {"promise/", "Promise"},
    // A library's name comes from an import, and a file often extends or wraps
    // it under the same name, as in `const test = base.extend({})`.
    {"cypress/", ""},
    {"jest/", ""},
    {"playwright/", ""},
    {"react/", ""},
    {"solid/", ""},
    {"storybook/", ""},
    {"testing-library/", ""},
    {"vitest/", ""},
    // The rule is about what a value is called: a callback, a secret, a template
    // tag, an error class.
    {"promise/no-callback-in-promise", "cb"},
    {"security/detect-possible-timing-attacks", "password"},
    {"unicorn/template-indent", "sql"},
    {"unicorn/throw-new-error", ""},
    // It compares the names of a type and a constructor, whatever they are.
    {"typescript/consistent-generic-constructors", ""},
  }
  entries, err := loadLintCorpus(lintCorpusRoot)
  if err != nil {
    t.Fatal(err)
  }
  root := memoryProjectRoot(t)
  compared := 0
  for _, entry := range entries {
    if len(entry.Expected) == 0 || len(entry.Companions) != 0 {
      continue
    }
    files, err := corpusProjectFiles(entry, true)
    if err != nil {
      t.Fatal(err)
    }
    config, err := decodeConfigJSON([]byte(files["lint.config.json"]))
    if err != nil {
      t.Fatal(err)
    }
    resolver, err := parseExternalConfigStore(config, root)
    if err != nil {
      t.Fatal(err)
    }
    engine := NewEngineWithResolver(resolver)
    if engine.NeedsTypeChecker() {
      continue
    }
    engine.SetCurrentDirectory(root)
    location := filepath.Join(root, filepath.FromSlash(entry.SourcePath))
    parse := func(source string) *shimast.SourceFile {
      if strings.EqualFold(filepath.Ext(location), ".tsx") {
        return parseTSXFile(t, location, source)
      }
      return parseTSFile(t, location, source)
    }
    // findings counts what each rule reports in source behind a declaration.
    findings := func(declared, source string) map[string]int {
      prefix := "const " + declared + " = given;\n"
      counts := map[string]int{}
      for _, finding := range engine.Run([]*shimast.SourceFile{parse(prefix + source)}, nil) {
        if finding.Pos >= len(prefix) {
          counts[finding.Rule]++
        }
      }
      return counts
    }
    file := parse(entry.Source)
    scopes := lexicalScopesOf(&Context{File: file}, file.AsNode())
    reads := map[string][]*shimast.Node{}
    walkDescendants(file.AsNode(), func(node *shimast.Node) {
      if !isValueReference(node) || identifierText(node) == "" {
        return
      }
      if binding := scopes.bindingOf(node); binding == nil || isAmbientDeclaration(binding.declaration) {
        name := identifierText(node)
        reads[name] = append(reads[name], node)
      }
    })
    if len(reads) == 0 {
      continue
    }
    known := findings("unusedZz", entry.Source)
    for _, name := range slices.Sorted(maps.Keys(reads)) {
      respelled := entry.Source
      for _, node := range slices.Backward(reads[name]) {
        respelled = respelled[:shimscanner.SkipTrivia(entry.Source, node.Pos())] + name + "Zz" + respelled[node.End():]
      }
      without, hidden := findings("unusedZz", respelled), findings(name, entry.Source)
      for rule, count := range known {
        if without[rule] >= count {
          continue
        }
        compared++
        if hidden[rule] > without[rule] && !slices.ContainsFunc(byName, func(row struct{ prefix, name string }) bool {
          return (row.name == "" || row.name == name) && strings.HasPrefix(rule, row.prefix)
        }) {
          t.Errorf("%s: %s reports %s although the file declares it", entry.RelativeFile, rule, name)
        }
      }
    }
  }
  if compared == 0 {
    t.Error("no corpus file depends on a name")
  }
}
