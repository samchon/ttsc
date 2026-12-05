package linthost

import (
  "path/filepath"
  "reflect"
  "regexp"
  "sort"
  "strconv"
  "testing"
)

// TestPreferConstPreservesMigratedLexicalFixture verifies the authored lexical
// and tagged-template sources through the Go check command.
//
//  1. Write both sources and configure the two rules and an unknown rule.
//  2. Run check through the existing manifest and real Program/Checker.
//  3. Require exact source ranges, rule codes and the unknown-rule warning.
//
// @evidence contracts/testing.md#behavioral-verification The direct check exits 2 with empty stdout, three exact prefer-const errors, a tagged-template no-unused-expressions error, their diagnostic codes and the made-up-rule warning.
// @evidence contracts/testing.md#independent-expectations The original annotations specify file, rule, line and severity. Literal columns and the four original diagnostic codes complete the expected population.
// @evidence contracts/testing.md#distinguishing-cases Stable bindings contrast with reassigned siblings. The second file selects a different rule and code. The unknown rule produces its warning and adds no finding.
// @evidence contracts/testing.md#execution-ownership This untagged Go unit invokes the in-process check command with a real Program on authored files. The installed lint transport owns package discovery and launcher forwarding.
func TestPreferConstPreservesMigratedLexicalFixture(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "src", "case.ts"), `function shouldReport(): number {
  // expect: prefer-const error
  let value = 1;
  return value;
}

function sameNameButReassigned(): number {
  let value = 1;
  value += 1;
  return value;
}

let assignedLater: number;
// expect: prefer-const error
assignedLater = 1;

const input = { first: 1, second: 2 };
// expect: prefer-const error
let { first, second } = input;
first += 1;

console.log(
  shouldReport(),
  sameNameButReassigned(),
  assignedLater,
  first,
  second,
);
`)
  writeFile(t, filepath.Join(root, "src", "unused.ts"), "declare const tag: (strings: TemplateStringsArray) => string;\n// expect: no-unused-expressions error\ntag`value`;\n")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noEmit": true,
    "rootDir": "src"
  },
  "files": ["src/case.ts", "src/unused.ts"]
}
`)
  writeFile(t, filepath.Join(root, "package.json"), `{
  "private": true,
  "devDependencies": {
    "@ttsc/lint": "*"
  }
}
`)
  writeFile(t, filepath.Join(root, "lint.config.json"), `{
  "rules": {
    "prefer-const": "error",
    "no-unused-expressions": "error",
    "made-up-rule": "error"
  }
}
`)
  code, stdout, stderr := captureCommandOutput(t, func() int {
    return run([]string{"check", "--cwd", root, "--plugins-json", lintManifest(t)})
  })
  rendered := ansiControlSequencePattern.ReplaceAllString(stderr, "")
  pattern := regexp.MustCompile(`(?m)(case\.ts|unused\.ts):(\d+):(\d+)\s+-\s+error\s+(TS\d+):\s*\[([@\w/-]+)\]`)
  type diagnostic struct {
    file, code, rule string
    line, column     int
  }
  actual := []diagnostic{}
  for _, match := range pattern.FindAllStringSubmatch(rendered, -1) {
    line, err := strconv.Atoi(match[2])
    if err != nil {
      t.Fatal(err)
    }
    column, err := strconv.Atoi(match[3])
    if err != nil {
      t.Fatal(err)
    }
    actual = append(actual, diagnostic{match[1], match[4], match[5], line, column})
  }
  expected := []diagnostic{
    {"case.ts", "TS17397", "prefer-const", 3, 7},
    {"case.ts", "TS17397", "prefer-const", 15, 1},
    {"case.ts", "TS17397", "prefer-const", 19, 14},
    {"unused.ts", "TS17505", "no-unused-expressions", 3, 1},
  }
  codes := regexp.MustCompile(`\bTS\d+:`).FindAllString(rendered, -1)
  sort.Strings(codes)
  wantCodes := []string{"TS17397:", "TS17397:", "TS17397:", "TS17505:"}
  warning := regexp.MustCompile(`(?m)^@ttsc/lint: ignoring unknown rule "made-up-rule"$`).FindAllString(rendered, -1)
  if code != 2 || stdout != "" || !reflect.DeepEqual(actual, expected) || !reflect.DeepEqual(codes, wantCodes) || len(warning) != 1 {
    t.Fatalf("prefer-const original lexical fixture: code=%d stdout=%q\nwant=%+v\ngot=%+v\nstderr=%s", code, stdout, expected, actual, stderr)
  }
}
