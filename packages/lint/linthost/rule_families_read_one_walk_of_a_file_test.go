package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRuleFamiliesReadOneWalkOfAFile verifies the rules of a framework plugin
// take the nodes and names of a file from what an earlier rule of the walk
// left, instead of searching the tree again.
//
// Each of these plugins has up to thirty rules that visit the SourceFile. Every
// one once walked the whole file, whether or not the file used the framework.
//
//  1. Check an authored source with one rule of a family and require its report.
//  2. Check it with a sibling over the same memo and require its report too.
//  3. Empty the shared value and require silence from the sibling, which would
//     still report if it read the tree.
//
// @evidence contracts/testing.md#behavioral-verification Registered rules run over parsed files and their own reports are counted, first with the shared value they built and then with an emptied one.
// @evidence contracts/testing.md#independent-expectations Each source breaks both named rules once by the frameworks' documented policies, so the report counts do not come from the memo.
// @evidence contracts/testing.md#distinguishing-cases The emptied value separates a rule that reads the shared one from a rule that walks again and would report the same finding.
// @evidence contracts/testing.md#execution-ownership Virtual files and direct rule calls need no Program, checker or process.
func TestRuleFamiliesReadOneWalkOfAFile(t *testing.T) {
  noNodes := &fileNodes{}
  for _, scenario := range []struct {
    source      string
    first, next string
    key, empty  any
  }{
    {
      source: "test.only('a', () => {});\npage.pause();\n",
      first:  "playwright/no-focused-test", next: "playwright/no-page-pause",
      key: fileNodesKey{}, empty: noNodes,
    },
    {
      source: "fit('a', () => {});\nxit('b', () => {});\n",
      first:  "jest/no-focused-tests", next: "jest/no-disabled-tests",
      key: fileNodesKey{}, empty: noNodes,
    },
    {
      source: "app.use(express.csrf());\napp.use(express.methodOverride());\n",
      first:  "security/detect-no-csrf-before-method-override", next: "security/detect-no-csrf-before-method-override",
      key: fileNodesKey{}, empty: noNodes,
    },
    {
      source: "import { useQuery, QueryClient } from '@tanstack/react-query';\nfunction App() {\n  const client = new QueryClient();\n  const { data, ...rest } = useQuery({});\n}\n",
      first:  "tanstack-query/stable-query-client", next: "tanstack-query/no-rest-destructuring",
      key: fileNodesKey{}, empty: noNodes,
    },
    {
      source: "import { cleanup, screen } from '@testing-library/react';\ncleanup();\nscreen.getByTestId('a');\n",
      first:  "testing-library/no-manual-cleanup", next: "testing-library/no-test-id-queries",
      key: testingLibraryStateKey{}, empty: &testingLibraryState{},
    },
    {
      source: "import { createSignal } from 'solid-js';\nconst a = <div className=\"a\" />;\nconst b = <div innerHTML={c} />;\n",
      first:  "solid/no-react-specific-props", next: "solid/no-innerhtml",
      key: solidStateKey{}, empty: &solidState{},
    },
    {
      source: "function App() {\n  const [value, setValue] = useState({ a: 1 });\n  setValue(value);\n  value.a = 2;\n  return null;\n}\n",
      first:  "react/set-state-in-render", next: "react/immutability",
      key: reactHooksFunctionsKey{}, empty: map[*shimast.Node]*reactHooksFunction{},
    },
    {
      source: "/** @returs a */\nexport const value = 1;\n",
      first:  "jsdoc/check-tag-names", next: "jsdoc/require-description",
      key: parsedJSDocBlocksKey{}, empty: []parsedJSDocBlock{},
    },
  } {
    file := parseTSXFile(t, "/virtual/family.tsx", scenario.source)
    memo := &fileMemo{}
    reports := func(name string) int {
      rule, count := LookupRule(name), 0
      if rule == nil {
        t.Fatalf("no rule %s", name)
      }
      rule.Check(&Context{
        File:     file,
        Severity: SeverityError,
        rule:     rule,
        collect:  func(*Finding) { count++ },
        fileMemo: memo,
      }, file.AsNode())
      return count
    }
    for _, name := range []string{scenario.first, scenario.next} {
      if got := reports(name); got != 1 {
        t.Errorf("%s reported %d times, want 1", name, got)
      }
    }
    if _, ok := memo.values[scenario.key]; !ok {
      t.Errorf("%s left nothing for its siblings", scenario.first)
      continue
    }
    memo.values[scenario.key] = scenario.empty
    if got := reports(scenario.next); got != 0 {
      t.Errorf("%s walked the file again and reported %d times", scenario.next, got)
    }
  }
}
