package linthost

import (
  "path/filepath"
  "sort"
  "testing"
)

func runMigratedNoMisusedPromisesContexts(t *testing.T, source string) ([]int, int, string, string) {
  t.Helper()
  root := seedLintProject(t, source)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","strict":true,"noEmit":true,"rootDir":"src","lib":["ES2022","DOM","ESNext.Disposable"]},"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(root, "package.json"), `{"devDependencies":{"@ttsc/lint":"*"}}`)
  seedLintRules(t, root, map[string]string{"typescript/no-misused-promises": "error"})
  code, stdout, stderr := runCommand(t, []string{"check", "--cwd", root, "--plugins-json", lintManifest(t)})
  lines := []int{}
  for _, finding := range renderedRuleFindings(t, stderr, "main.ts") {
    if finding.Rule == "typescript/no-misused-promises" && finding.Severity == SeverityError {
      lines = append(lines, finding.Line)
    }
  }
  sort.Ints(lines)
  return lines, code, stdout, stderr
}
