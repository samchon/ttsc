package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "path/filepath"
  "strings"
  "testing"
  "testing/iotest"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// A contributor that reads types gets a checker that is no other rule's.
var serveTypedRule = declareFileRule(projectResultFileRuleTestDouble{name: "serve-test/typed", needsTypeChecker: true})

// TestServeLoopsOutliveABrokenRequest verifies that both resident hosts answer
// a request they cannot serve and go on with the next one.
//
// One process serves an editor or a whole watch. A request that ended it would
// take every other document and project with it, and state a panic left half
// built must not answer later.
//
//  1. End the input of each loop well, with a read error, and with an output
//     that refuses the reply. Require the exit status and the reason.
//  2. Send the check host a line that is no JSON, a request whose Program panics
//     while it loads, and good ones around them. Require each status and reason,
//     and a new Program after the panic.
//  3. Enable a rule that needs a checker of its own over a Program without one.
//     The same Program must get one.
//  4. Send the editor host the same broken requests.
//  5. Repair the source and panic while the editor host applies that change.
//     The next answer must hold the repaired text, though nothing names the
//     change again.
//
// @evidence contracts/testing.md#behavioral-verification Runs both production loops and request handlers over authored lines and a real project.
// @evidence contracts/testing.md#independent-expectations The protocol documents status 2 for a failed request and a failed stream; the authored var declaration and awaited number define the answers around them.
// @evidence contracts/testing.md#distinguishing-cases Malformed JSON, a panic while a Program loads and one while it takes a change, a closed input, a failing input and a failing output are separate, as are a request before and after each failure.
// @evidence contracts/testing.md#execution-ownership The streams are readers and writers of the case and the hosts run in the test process, so nothing is started.
func TestServeLoopsOutliveABrokenRequest(t *testing.T) {
  // No barrier of a rule stands around the host of a Program.
  broken := false
  process := &lintProcess{wrapHost: func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
    if broken {
      panic("broken host")
    }
    return shareFixtureLibraries(host)
  }}
  serveTypedRule.checks(t, func(ctx *publicrule.Context) {
    ctx.ReportRange(0, 1, fmt.Sprintf("a checker: %t", ctx.Checker != nil))
  })

  root := writeIncludedProject(t, map[string]string{
    "main.ts": "var a = 1;\nexport async function run() {\n  return (await a) + 1;\n}\n",
  })
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}

  refusing := refusingWriter{errors.New("closed output")}
  for name, serve := range map[string]func(io.Reader, io.Writer, io.Writer, []string) int{
    "check-serve": process.runCheckServeWithIO,
    "lsp-serve":   process.runLSPServeWithIO,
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
  base.noEmit, base.process = true, process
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
    {line: `{"invalidate":true}`, broken: true, want: "check-serve: request panicked: broken host", loads: 1},
    {line: "{}", want: "[no-var]", loads: 2},
    {line: "{}", want: "[no-var]", loads: 2},
    {
      line:  "{}",
      rules: map[string]string{"typescript/await-thenable": "error"},
      want:  "[typescript/await-thenable]",
      loads: 2,
    },
    {line: "{}", rules: map[string]string{serveTypedRule.name: "error"}, want: "a checker: true", loads: 2},
  } {
    if step.rules != nil {
      seedLintRules(t, root, step.rules)
    }
    broken = step.broken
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

  seedLintRules(t, root, map[string]string{"no-var": "error"})
  editor := residentEditor(t, root)
  editor.process, editor.stderr = process, io.Discard
  main := filepath.Join(root, "src", "main.ts")
  for index, step := range []struct {
    line string
    // text replaces the source, and the request then reports the change.
    text   string
    broken bool
    code   int
    want   string
    // empty wants the document and the project, both without a finding. The
    // package registers project rules, so the project always answers.
    empty bool
  }{
    {line: "{", code: 2, want: "lsp-serve: invalid request: "},
    {line: `{"verb":"lsp-unknown"}`, code: 2, want: `lsp-serve: unknown verb \"lsp-unknown\"`},
    {broken: true, code: 2, want: "lsp-serve: request panicked: broken host"},
    {want: "no-var"},
    {text: "export const a = 1;\n", broken: true, code: 2, want: "lsp-serve: request panicked: broken host"},
    {empty: true},
  } {
    line := step.line
    if line == "" {
      message := serveLSPRequest{Verb: "lsp-diagnostics", URI: lintTestFileURI(t, main)}
      if step.text != "" {
        writeFile(t, main, step.text)
        message.Changed = []string{message.URI}
      }
      request, err := json.Marshal(message)
      if err != nil {
        t.Fatal(err)
      }
      line = string(request)
    }
    broken = step.broken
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
    if step.empty {
      var result lspDiagnosticsResult
      if err := json.Unmarshal(answer.Result, &result); err != nil || result.Document == nil || len(result.Document) != 0 ||
        result.Project == nil || result.Project.Diagnostics == nil || len(result.Project.Diagnostics) != 0 {
        t.Errorf("editor request %d: %s (%v), want an empty document and an empty project", index, answer.Result, err)
      }
    }
  }
}

// refusingWriter refuses every write.
type refusingWriter struct{ err error }

func (w refusingWriter) Write([]byte) (int, error) { return 0, w.err }
