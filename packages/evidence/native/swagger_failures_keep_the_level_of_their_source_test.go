package evidence

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies a Swagger failure is reported at the level of the source it belongs
 * to, wherever it arises, and that a failed normalizer shows no secret of a
 * URL.
 *
 * All sources of a graph go to one process and come back in one answer. A level
 * taken from the graph as a whole would let a warning fail the build.
 *
 *  1. Refer to one source at error and one at warning level.
 *  2. Fail both by the native read, from memory and by every kind of answer.
 *  3. Remember one of them and let the process fail for the other alone.
 *  4. Let the process of two remote sources end with their full URLs on standard error.
 *
 * @evidence contracts/testing.md#behavioral-verification loadSwaggerInventories reports one diagnostic for each source with that source's level: a missing file, a remembered rejection, a rejected, malformed, repeated and forgotten document. A process that could not answer is reported once, at the strongest level among the sources it was asked for.
 * @evidence contracts/testing.md#independent-expectations The levels are the configured ones, and every diagnostic is matched by the literal name of its source. Hosts and paths of the URLs must remain while user names, passwords and tokens must not.
 * @evidence contracts/testing.md#distinguishing-cases Either source is remembered in turn, so the failing one is once the weaker and once the stronger of the graph. The two URLs hold different secrets.
 * @evidence contracts/testing.md#execution-ownership The loader runs in the Go test process over temporary files, an isolated cache and a supplied process. Nothing is started and no address is contacted.
 */
func TestSwaggerFailuresKeepTheLevelOfTheirSource(t *testing.T) {
  levels := map[string]rule.Severity{"strong.json": rule.SeverityError, "weak.json": rule.SeverityWarn}
  documents := map[string]string{
    "strong.json": swaggerCacheDocument,
    "weak.json":   `{"openapi":"3.1.0","paths":{}}`,
  }
  written := t.TempDir()
  for source, content := range documents {
    if err := os.WriteFile(filepath.Join(written, source), []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  load := func(root string, bridge evidenceBridgeEdge) graphDiagnostics {
    t.Helper()
    config := decodeInventoryConfig(t, root, `{"claims":[{"type":"typescript","files":["src/**"],"reference":[
      {"type":"swagger","file":"strong.json","severity":"error"},
      {"type":"swagger","file":"weak.json","severity":"warning"}
    ]}]}`)
    resolveGraphSeverities(&config, rule.SeverityError)
    config.bridge = bridge
    _, problems := loadSwaggerInventories(root, config)
    return problems
  }
  each := func(format string) string {
    return strings.ReplaceAll(format, "SOURCE", "strong.json") + "," + strings.ReplaceAll(format, "SOURCE", "weak.json")
  }
  remember := func(source string, outcome swaggerDocumentOutcome) {
    swaggerDocuments.store(swaggerDigestOf([]byte(documents[source])), outcome)
  }

  for _, scenario := range []struct {
    name, root, want string
    remembered       bool
    bridge           evidenceBridgeEdge
  }{
    {"missing files", t.TempDir(), "could not normalize", false, noProcess},
    {"remembered rejections", written, "could not normalize", true, noProcess},
    {"rejections", written, "could not normalize", false, answering(`{"documents":[],"problems":[` + each(`{"source":"SOURCE","digest":"","message":"no"}`) + `]}`)},
    {"malformed operations", written, "contains an operation method", false, answering(`{"documents":[` + each(`{"source":"SOURCE","digest":"","operations":[{"method":"","path":"/a"}]}`) + `],"problems":[]}`)},
    {"repeated documents", written, "more than once", false, answering(`{"documents":[` + each(`{"source":"SOURCE","digest":"","operations":[]},{"source":"SOURCE","digest":"","operations":[]}`) + `],"problems":[]}`)},
    {"forgotten documents", written, "returned no result", false, answering(`{"documents":[],"problems":[]}`)},
  } {
    isolateSwaggerCache(t)
    if scenario.remembered {
      for source := range documents {
        remember(source, swaggerDocumentOutcome{Rejected: true, Problem: "no"})
      }
    }
    problems := load(scenario.root, scenario.bridge)
    if len(problems) != 2 {
      t.Errorf("%s: want one diagnostic for each source, got %+v", scenario.name, problems)
    }
    for source, level := range levels {
      for _, problem := range problems {
        if strings.Contains(problem.Message, "'"+source+"'") && (problem.Severity != level || !strings.Contains(problem.Message, scenario.want)) {
          t.Errorf("%s: %s wants %q at level %v, got %+v", scenario.name, source, scenario.want, level, problem)
        }
      }
      if countProblemsContaining(problems, "'"+source+"'") != 1 {
        t.Errorf("%s: %s is not named once in %+v", scenario.name, source, problems)
      }
    }
  }

  failing := ending("", "", errors.New("exit status 1"))
  for remembered, want := range map[string]rule.Severity{
    "strong.json": rule.SeverityWarn,
    "weak.json":   rule.SeverityError,
    "":            rule.SeverityError,
  } {
    isolateSwaggerCache(t)
    if remembered != "" {
      remember(remembered, swaggerDocumentOutcome{})
    }
    if problems := load(written, failing); len(problems) != 1 || problems[0].Severity != want {
      t.Errorf("a failed process with %q remembered: want one diagnostic at level %v, got %+v", remembered, want, problems)
    }
  }

  const first, second = "https://first-user:first-password@one.invalid/schema?token=first-token", "https://second-user:second-password@two.invalid/schema?token=second-token"
  isolateSwaggerCache(t)
  config := swaggerCacheConfig(t, first, second)
  config.bridge = ending("", "cannot fetch "+first+" nor "+second, errors.New("exit status 1"))
  _, problems := loadSwaggerInventories(t.TempDir(), config)
  if len(problems) != 1 {
    t.Fatalf("want one diagnostic for the failed process, got %+v", problems)
  }
  for text, want := range map[string]bool{
    "one.invalid/schema": true, "two.invalid/schema": true,
    "first-": false, "second-": false,
  } {
    if strings.Contains(problems[0].Message, text) != want {
      t.Errorf("message holds %q: want %v in %s", text, want, problems[0].Message)
    }
  }
}
