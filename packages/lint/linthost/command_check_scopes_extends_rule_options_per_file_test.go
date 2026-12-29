package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandCheckScopesExtendsRuleOptionsPerFile verifies each file is judged
// with the severity and options of the config entries that match its path.
//
// Both files contain both selectable nodes, so options that leak from one entry
// to the other show as a further finding.
//
//  1. Extend a config that forbids variables by an entry for `tests/**` that
//     forbids `debugger`.
//  2. Check two equal files, one of them in `tests`.
//  3. Require one finding for each, with its own severity and message.
//
// @evidence contracts/testing.md#behavioral-verification Actual check renders exactly two no-restricted-syntax findings: main.ts gets inherited VariableDeclaration error and tests/unit.ts gets matching DebuggerStatement warning, although both sources contain both node kinds.
// @evidence contracts/testing.md#independent-expectations Independently authored extends base/child JSON, selectors, literal source kinds and severity/message checks specify each file outcome; exact total two rejects duplicate or leaked options.
// @evidence contracts/testing.md#distinguishing-cases Identical sources under matching and nonmatching paths isolate per-file options ownership from source differences. Inherited error and scoped warning distinguish severity and option tuple replacement together.
// @evidence contracts/testing.md#execution-ownership Real Go command, JSON inheritance, bound resolver, in-process compiler, Engine and renderer execute once against temporary fixtures; no script evaluator, native producer, installation or subprocess runs.
func TestCommandCheckScopesExtendsRuleOptionsPerFile(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
    "compilerOptions": {
      "skipDefaultLibCheck": true,
      "target": "ES2022",
      "module": "commonjs",
      "strict": true,
      "rootDir": "."
    },
    "files": ["src/main.ts", "tests/unit.ts"]
  }`)
  source := "export {};\nconst value = 1;\ndebugger;\n"
  writeFile(t, filepath.Join(root, "src", "main.ts"), source)
  writeFile(t, filepath.Join(root, "tests", "unit.ts"), source)
  writeFile(t, filepath.Join(root, "base.json"), `{
    "rules": {
      "no-restricted-syntax": ["error", "VariableDeclaration"]
    }
  }`)
  writeFile(t, filepath.Join(root, "lint.config.json"), `{
    "extends": "./base.json",
    "files": ["tests/**"],
    "rules": {
      "no-restricted-syntax": ["warning", "DebuggerStatement"]
    }
  }`)

  code, stdout, stderr := runCommand(t, []string{"check", "--cwd", root, "--plugins-json", lintManifest(t)})
  if code != 2 || stdout != "" || strings.Count(stderr, "[no-restricted-syntax]") != 2 {
    t.Fatalf("scoped command diagnostics mismatch: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  cleanStderr := ansiControlSequencePattern.ReplaceAllString(stderr, "")
  var mainDiagnostic, unitDiagnostic string
  for _, line := range strings.Split(cleanStderr, "\n") {
    if !strings.Contains(line, "[no-restricted-syntax]") {
      continue
    }
    if strings.Contains(line, "main.ts") {
      mainDiagnostic = line
    }
    if strings.Contains(line, "unit.ts") {
      unitDiagnostic = line
    }
  }
  if !strings.Contains(mainDiagnostic, "error TS") ||
    !strings.Contains(mainDiagnostic, "Using 'VariableDeclaration' is not allowed.") ||
    !strings.Contains(unitDiagnostic, "warning TS") ||
    !strings.Contains(unitDiagnostic, "Using 'DebuggerStatement' is not allowed.") {
    t.Fatalf("command did not preserve per-file options: %q", stderr)
  }
}
