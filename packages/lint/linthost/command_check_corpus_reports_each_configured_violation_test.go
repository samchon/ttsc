package linthost

import (
  "bytes"
  "reflect"
  "regexp"
  "sort"
  "strconv"
  "strings"
  "testing"
)

// TestCommandCheckCorpusReportsEachConfiguredViolation verifies that one
// project's mixed rule policies report exactly the annotated violations.
//
// The eight lint-violations policies combine error, warn and off severities
// over one source. Each rule's own corpus proves its sites in isolation; this
// case proves the combination: every configured rule fires at its annotated
// line with its configured severity, the off rule stays silent on a site it
// would report, and the errors fail the check.
//
//  1. Write the eight policies and a source whose `// expect:` comments name
//     the rule and severity of the next code line.
//  2. Run check through the real Program and renderer.
//  3. Compare the rendered (line, severity, rule) set with the annotations,
//     and require status 2 and silent stdout.
//
// @evidence contracts/testing.md#behavioral-verification RunCheckWithIO checks the authored source under the eight policies; the rendered banners must equal the annotated population, with no no-non-null-assertion finding and status 2.
// @evidence contracts/testing.md#independent-expectations The authored annotations and configured severities define the expected population; the off rule's silence is fixed by its configured policy on a non-null assertion it would otherwise report.
// @evidence contracts/testing.md#distinguishing-cases Error and warn severities share one run, so a severity leaking across rules changes a rendered banner. The off rule's site distinguishes a disabled rule from an absent one. A missing, duplicated or extra finding changes the compared population.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the check entry point in process on a temporary project and builds no native contributor. Package discovery and ttsc transport belong to the `utility/lint-transport` boundary.
func TestCommandCheckCorpusReportsEachConfiguredViolation(t *testing.T) {
  runBesideOthers(t)
  source := `// expect: no-var error
var legacy = 1;

function takesAnyArg(
  // expect: typescript/no-explicit-any warn
  x: any,
): number {
  return Number(x);
}

// expect: typescript/no-explicit-any warn
function returnsAny(): any {
  return null;
}

function debugMe(): void {
  // expect: no-debugger error
  debugger;
}

function loose(x: number, y: number): boolean {
  // expect: eqeqeq error
  return x == y;
}

// expect: typescript/no-empty-interface warn
interface Empty {}

function suspect(arr: number[]): void {
  // expect: prefer-for-of warn
  for (let i = 0; i < arr.length; i++) {
    console.log(arr[i]);
  }
}

function nullably(x: number | null, y: number): boolean {
  // expect: typescript/no-confusing-non-null-assertion error
  return x! === y;
}

function probe(x: number | null): number {
  return x!;
}

console.log(legacy, takesAnyArg(0), returnsAny(), loose(1, 2), debugMe, suspect, nullably, probe);
const _empty: Empty = {};
void _empty;
`
  root := seedCommandLintCorpusProject(t, `{
    "rules": {
      "no-var": "error",
      "typescript/no-explicit-any": "warn",
      "typescript/no-non-null-assertion": "off",
      "no-debugger": "error",
      "eqeqeq": "error",
      "typescript/no-empty-interface": "warn",
      "prefer-for-of": "warn",
      "typescript/no-confusing-non-null-assertion": "error"
    }
  }`, source)

  expected := []string{}
  annotation := regexp.MustCompile(`^\s*// expect: (\S+) (error|warn)$`)
  pending := ""
  for index, line := range strings.Split(source, "\n") {
    if match := annotation.FindStringSubmatch(line); match != nil {
      severity := map[string]string{"error": "error", "warn": "warning"}[match[2]]
      pending = severity + " " + match[1]
      continue
    }
    if pending != "" && strings.TrimSpace(line) != "" {
      expected = append(expected, strconv.Itoa(index+1)+" "+pending)
      pending = ""
    }
  }
  if len(expected) != 8 {
    t.Fatalf("the source must annotate eight violations, got %v", expected)
  }

  var stdout, stderr bytes.Buffer
  status := checkFixture([]string{
    "--cwd", root, "--plugins-json", lintManifest(t), "--noEmit",
  }, &stdout, &stderr)
  rendered := ansiControlSequencePattern.ReplaceAllString(stderr.String(), "")
  words := map[Severity]string{SeverityError: "error", SeverityWarn: "warning"}
  actual := []string{}
  for _, finding := range renderedRuleFindings(t, rendered, "main.ts") {
    actual = append(actual, strconv.Itoa(finding.Line)+" "+words[finding.Severity]+" "+finding.Rule)
  }
  sort.Strings(expected)
  sort.Strings(actual)
  if status != 2 || stdout.Len() != 0 || !reflect.DeepEqual(actual, expected) {
    t.Fatalf("mixed policies: status=%d stdout=%q\nwant=%v\ngot=%v\nstderr=%s", status, stdout.String(), expected, actual, rendered)
  }
  if strings.Contains(rendered, "[typescript/no-non-null-assertion]") {
    t.Fatalf("the off rule reported a finding:\n%s", rendered)
  }
}
