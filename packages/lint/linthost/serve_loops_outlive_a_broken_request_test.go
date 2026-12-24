package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"
  "testing/iotest"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// brokenMetadataRule panics where no rule barrier stands: the engine reads
// Visits while it is built.
type brokenMetadataRule struct{ broken *atomic.Bool }

func (brokenMetadataRule) Name() string { return "serve-test/broken-metadata" }
func (r brokenMetadataRule) Visits() []shimast.Kind {
  if r.broken.Load() {
    panic("broken metadata")
  }
  return nil
}
func (brokenMetadataRule) Check(*Context, *shimast.Node) {}

// TestServeLoopsOutliveABrokenRequest verifies that both resident hosts answer
// a request they cannot serve and go on with the next one.
//
// One process serves an editor or a whole watch. A request that ended it would
// take every other document and project with it, and state a panic left half
// built must not answer later.
//
//  1. End the input of each loop well, with a read error, and with an output
//     that refuses the reply. Require the exit status and the reason.
//  2. Send the check host a line that is no JSON, a request whose engine cannot
//     be built, and good ones around them. Require each status and reason, and a
//     new Program after the panic.
//  3. Enable a rule that needs a checker of its own over a Program without one.
//     The same Program must get one.
//  4. Send the editor host the same broken requests.
//
// @evidence contracts/testing.md#behavioral-verification Runs both production loops and request handlers over authored lines and a real project.
// @evidence contracts/testing.md#independent-expectations The protocol documents status 2 for a failed request and a failed stream; the authored var declaration and awaited number define the answers around them.
// @evidence contracts/testing.md#distinguishing-cases Malformed JSON, a panic, a closed input, a failing input and a failing output are separate, as are a request before and after each failure.
// @evidence contracts/testing.md#execution-ownership The streams are readers and writers of the case and the hosts run in the test process, so nothing is started.
func TestServeLoopsOutliveABrokenRequest(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  broken := &atomic.Bool{}
  faulty := brokenMetadataRule{broken}
  registered.rules[faulty.Name()] = faulty
  t.Cleanup(func() { delete(registered.rules, faulty.Name()) })

  // A contributor that reads types gets a checker that is no other rule's.
  const typed = "serve-test/typed"
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:             typed,
    needsTypeChecker: true,
    check: func(ctx *publicrule.Context) {
      ctx.ReportRange(0, 1, fmt.Sprintf("a checker: %t", ctx.Checker != nil))
    },
  })

  root := writeIncludedProject(t, map[string]string{
    "main.ts": "var a = 1;\nexport async function run() {\n  return (await a) + 1;\n}\n",
  })
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}

  installResidentEditor(t)
  refusing := refusingWriter{errors.New("closed output")}
  for name, serve := range map[string]func(io.Reader, io.Writer, io.Writer, []string) int{
    "check-serve": runCheckServeWithIO,
    "lsp-serve":   runLSPServeWithIO,
  } {
    var out, errOut bytes.Buffer
    if code := serve(strings.NewReader("\n{\n["), &out, &errOut, args); code != 0 ||
      strings.Count(out.String(), "invalid request: ") != 2 {
      t.Errorf("%s ends a closed input with %d, answers %q and says %q", name, code, out.String(), errOut.String())
    }
    out.Reset()
    errOut.Reset()
    failing := io.MultiReader(strings.NewReader("{\n"), iotest.ErrReader(errors.New("broken input")))
    if code := serve(failing, &out, &errOut, args); code != 2 ||
      strings.Count(out.String(), "invalid request: ") != 1 ||
      !strings.Contains(errOut.String(), name+": read error: broken input") {
      t.Errorf("%s ends a failing input with %d, answers %q and says %q", name, code, out.String(), errOut.String())
    }
    errOut.Reset()
    if code := serve(strings.NewReader("{\n{\n"), refusing, &errOut, args); code != 2 ||
      strings.Count(errOut.String(), name+": write error: closed output") != 1 {
      t.Errorf("%s ends a failing output with %d and says %q", name, code, errOut.String())
    }
  }

  base, err := parseSubcommandFlagsWithIO("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  const directory = "unmoved"
  projects := newCheckServeProjects(base, directory)
  defer projects.close()
  for index, step := range []struct {
    line   string
    rules  map[string]string
    broken bool
    // want is a part of the reply's text, and loads its count of Programs.
    want  string
    loads int
  }{
    {line: "{", want: "check-serve: invalid request: "},
    {line: "{}", want: "[no-var]", loads: 1},
    {line: "[]", want: "check-serve: invalid request: "},
    {line: "{}", want: "[no-var]", loads: 1},
    {
      line:   "{}",
      rules:  map[string]string{"no-var": "error", faulty.Name(): "error"},
      broken: true,
      want:   "check-serve: request panicked: broken metadata",
      loads:  1,
    },
    {line: "{}", want: "[no-var]", loads: 2},
    {line: "{}", want: "[no-var]", loads: 2},
    {
      line:  "{}",
      rules: map[string]string{"typescript/await-thenable": "error"},
      want:  "[typescript/await-thenable]",
      loads: 2,
    },
    {line: "{}", rules: map[string]string{typed: "error"}, want: "a checker: true", loads: 2},
  } {
    if step.rules != nil {
      seedLintRules(t, root, step.rules)
    }
    broken.Store(step.broken)
    var out bytes.Buffer
    if err := projects.handle(step.line, json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var answer serveCheckResponse
    if err := json.Unmarshal(out.Bytes(), &answer); err != nil {
      t.Fatalf("request %d: %v in %q", index, err, out.String())
    }
    if answer.Status != 2 || !strings.Contains(answer.Stderr, step.want) || answer.Telemetry.ProgramLoads != step.loads {
      t.Errorf("request %d: status %d after %d loads with %q, want 2 after %d with %q",
        index, answer.Status, answer.Telemetry.ProgramLoads, answer.Stderr, step.loads, step.want)
    }
  }

  seedLintRules(t, root, map[string]string{"no-var": "error", faulty.Name(): "error"})
  editor := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", pluginsJSON: lintManifest(t), stderr: io.Discard}
  installResidentEditor(t)
  for index, step := range []struct {
    line   string
    broken bool
    code   int
    want   string
  }{
    {line: "{", code: 2, want: "lsp-serve: invalid request: "},
    {line: `{"verb":"lsp-unknown"}`, code: 2, want: `lsp-serve: unknown verb \"lsp-unknown\"`},
    {broken: true, code: 2, want: "lsp-serve: request panicked: broken metadata"},
    {want: "no-var"},
  } {
    line := step.line
    if line == "" {
      request, err := json.Marshal(serveLSPRequest{
        Verb: "lsp-diagnostics",
        URI:  lintTestFileURI(t, filepath.Join(root, "src", "main.ts")),
      })
      if err != nil {
        t.Fatal(err)
      }
      line = string(request)
    }
    broken.Store(step.broken)
    var out bytes.Buffer
    if err := handleServeLSPLine(line, editor, json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var answer serveLSPResponse
    if err := json.Unmarshal(out.Bytes(), &answer); err != nil {
      t.Fatalf("editor request %d: %v in %q", index, err, out.String())
    }
    if answer.Code != step.code || !strings.Contains(out.String(), step.want) {
      t.Errorf("editor request %d: %q, want code %d with %q", index, out.String(), step.code, step.want)
    }
  }
}

// refusingWriter refuses every write.
type refusingWriter struct{ err error }

func (w refusingWriter) Write([]byte) (int, error) { return 0, w.err }
