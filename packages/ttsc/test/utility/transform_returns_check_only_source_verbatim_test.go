package ttsc_test

import (
  "bytes"
  "encoding/json"
  "io"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// TestTransformReturnsCheckOnlySourceVerbatim verifies that a transform whose
// only plugin is a linked check answers with the user's own source text.
//
// The compiler API runs a project that has a check and no transform through the
// transform host, so one Program serves both. Printing its untouched tree would
// still reformat the source and drop comments, so the launcher asks with
// `--source-only`.
//
//  1. Ask one resident host for a source and then for an edit of it. Require
//     each text back byte for byte, with the check's warning beside it.
//  2. Transform once with and without the option. Only the option keeps the text.
//  3. Require a manifest that also names a transform to be refused.
//
// @evidence contracts/testing.md#behavioral-verification The actual transform-serve loop and the one-shot command load real projects and run a registered check over each Program.
// @evidence contracts/testing.md#independent-expectations The expected text is the authored source, whose spacing and trailing comment a printer would change. The warning is the probe's own literal.
// @evidence contracts/testing.md#distinguishing-cases The same source without the option comes back reprinted. An edited source proves that the resident host answers the new generation, and a second plugin entry is refused.
// @evidence contracts/testing.md#execution-ownership A Go unit over one temporary project with a fixed linked registration and in-process pipes. Closing the requests ends the host and releases its Programs.
func TestTransformReturnsCheckOnlySourceVerbatim(t *testing.T) {
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)
  driver.RegisterPlugin(checkOnlySourceProbe{})
  t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", "transform")
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"target":"es2022","types":[]},"files":["index.ts"]}`)
  options := []string{"--cwd", root, "--tsconfig", "tsconfig.json", "--noEmit"}
  args := append(append([]string{}, options...), "--plugins-json", `[{"name":"probe","stage":"check"}]`)
  verbatim := append(append([]string{}, args...), "--source-only")

  type envelope struct {
    TypeScript  map[string]string `json:"typescript"`
    Diagnostics []struct {
      Category    string `json:"category"`
      MessageText string `json:"messageText"`
    } `json:"diagnostics"`
  }

  requests, send := io.Pipe()
  receive, responses := io.Pipe()
  var hostErrors bytes.Buffer
  done := make(chan int, 1)
  go func() {
    defer requests.Close()
    defer responses.Close()
    done <- utility.RunTransformServe(requests, responses, &hostErrors, nil)
  }()
  t.Cleanup(func() {
    send.Close()
    receive.Close()
    if status := <-done; status != 0 {
      t.Errorf("transform-serve exit status=%d: %s", status, &hostErrors)
    }
  })
  encode, decode := json.NewEncoder(send), json.NewDecoder(receive)
  source := ""
  for _, value := range []string{"42", "43"} {
    source = "export   const answer = " + value + "; // retained\n"
    writeProjectFile(t, root, "index.ts", source)
    if err := encode.Encode(map[string]any{"nonce": "n-" + value, "args": verbatim}); err != nil {
      t.Fatal(err)
    }
    var answer envelope
    var frame struct {
      Nonce  string `json:"ttscTransformServe"`
      Status int    `json:"status"`
    }
    if err := decode.Decode(&answer); err != nil {
      t.Fatal(err)
    }
    if err := decode.Decode(&frame); err != nil {
      t.Fatal(err)
    }
    if frame.Nonce != "n-"+value || frame.Status != 0 || answer.TypeScript["index.ts"] != source {
      t.Fatalf("resident answer %+v: %q", frame, answer.TypeScript)
    }
    if len(answer.Diagnostics) != 1 || answer.Diagnostics[0].Category != "warning" ||
      answer.Diagnostics[0].MessageText != "check-only warning" {
      t.Fatalf("resident diagnostics: %+v", answer.Diagnostics)
    }
  }

  for _, command := range []struct {
    args []string
    kept bool
  }{{verbatim, true}, {args, false}} {
    var stdout, stderr bytes.Buffer
    status := utility.RunTransformWithIO(command.args, &stdout, &stderr)
    var answer envelope
    if err := json.Unmarshal(stdout.Bytes(), &answer); err != nil || status != 0 {
      t.Fatalf("one-shot status=%d stderr=%q decode=%v", status, &stderr, err)
    }
    text, found := answer.TypeScript["index.ts"]
    if !found || (text == source) != command.kept {
      t.Fatalf("one-shot %q kept=%v: %q", command.args, command.kept, text)
    }
  }

  var stderr bytes.Buffer
  mixed := append(append([]string{}, options...), "--source-only",
    "--plugins-json", `[{"name":"transform","stage":"transform"},{"name":"probe","stage":"check"}]`)
  if status := utility.RunTransformWithIO(mixed, io.Discard, &stderr); status != 2 ||
    !strings.Contains(stderr.String(), "source-only requires one check adapter") {
    t.Fatalf("mixed manifest status=%d stderr=%q", status, &stderr)
  }
}

type checkOnlySourceProbe struct{}

func (checkOnlySourceProbe) CheckDiagnostics(*driver.Program, driver.PluginContext) []driver.Diagnostic {
  return []driver.Diagnostic{{Severity: driver.SeverityWarning, Message: "check-only warning"}}
}
