package linthost

import (
  "path/filepath"
  "reflect"
  "regexp"
  "testing"
)

func assertMigratedNoUnusedExpressionRendering(t *testing.T, mainSource, jsxSource string) {
  t.Helper()
  root := seedLintProject(t, mainSource)
  writeFile(t, filepath.Join(root, "src", "default-jsx.tsx"), jsxSource)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"target":"ES2022","module":"commonjs","strict":true,"noEmit":true,"rootDir":"src","jsx":"preserve"},"include":["src"]}`)
  writeFile(t, filepath.Join(root, "package.json"), `{"private":true,"dependencies":{"@ttsc/lint":"*"}}`)
  seedLintRules(t, root, map[string]string{"no-unused-expressions": "error"})
  code, stdout, stderr := runCommand(t, []string{"check", "--cwd", root, "--plugins-json", lintManifest(t)})
  rendered := ansiControlSequencePattern.ReplaceAllString(stderr, "")
  actual := map[string][]ruleExpectation{
    "main.ts":         renderedRuleFindings(t, rendered, "main.ts"),
    "default-jsx.tsx": renderedRuleFindings(t, rendered, "default-jsx.tsx"),
  }
  expected := map[string][]ruleExpectation{
    "main.ts":         parseRuleExpectations(t, mainSource),
    "default-jsx.tsx": parseRuleExpectations(t, jsxSource),
  }
  codes := []string{}
  for _, match := range regexp.MustCompile(`\bTS(\d+):`).FindAllStringSubmatch(rendered, -1) {
    codes = append(codes, match[1])
  }
  if code != 2 || stdout != "" || !reflect.DeepEqual(actual, expected) ||
    !reflect.DeepEqual(codes, []string{"17505", "17505"}) {
    t.Fatalf("default expression rendering: code=%d stdout=%q codes=%v want=%+v got=%+v stderr=%s", code, stdout, codes, expected, actual, stderr)
  }
}
