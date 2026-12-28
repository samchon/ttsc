//go:build windows

package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandsRefuseADriveThatIsNoLetter verifies that the commands and both
// resident hosts answer for a path on a drive such as `1:`, which Windows takes
// for absolute.
//
// The compiler has no root for it. A command that passed it on ended in a panic,
// and a resident host dropped its Program for a document that it can answer for.
//
//  1. Give a command such a working directory, tsconfig, private config and
//     folder of the compiler arguments, one at a time.
//  2. Format a document below such a working directory.
//  3. Ask the editor host for such a document, open it unsaved, and report it as
//     changed.
//  4. Report such a file to the check host.
//
// @evidence contracts/testing.md#behavioral-verification The command dispatcher and the request handlers of both hosts answer, and their codes, messages, findings and Programs are compared.
// @evidence contracts/testing.md#independent-expectations Each message names the authored path. The var declaration of the project gives one finding whatever another path does.
// @evidence contracts/testing.md#distinguishing-cases Each way in is alone in its row. A question and an unsaved text leave the Program, and a reported file asks for a load.
// @evidence contracts/testing.md#execution-ownership Everything runs in this Go process on a temporary project. The test sets the variables of its process while it runs alone.
func TestCommandsRefuseADriveThatIsNoLetter(t *testing.T) {
  runAlone(t)
  root := writeIncludedProject(t, map[string]string{"main.ts": "var a = 1;\nexport { a };\n"})
  seedLintRules(t, root, map[string]string{"no-var": "error"})

  for _, row := range []struct {
    name        string
    arguments   []string
    environment map[string]string
    want        string
  }{
    {name: "a working directory", arguments: []string{"check", "--cwd", `1:\project`}, want: `loadProgram: cwd is not absolute: 1:\project`},
    {name: "a tsconfig", arguments: []string{"check", "--cwd", root, "--tsconfig", `1:\project\tsconfig.json`}, want: `loadProgram: tsconfig path is not absolute: 1:\project\tsconfig.json`},
    {
      name: "a private config", arguments: []string{"check", "--cwd", root},
      environment: map[string]string{semanticConfigPathEnv: `1:\owner.json`},
      want:        `linthost: semantic config path must be absolute: no absolute path: "1:\\owner.json"`,
    },
    {
      name: "a folder of the compiler arguments", arguments: []string{"check", "--cwd", root},
      environment: map[string]string{tsgoArgsEnv: `["--strict"]`, tsgoArgsCwdEnv: `1:\arguments`},
      want:        `loadProgram: tsgo args cwd is not absolute: 1:\arguments`,
    },
    {
      name:      "a document to format",
      arguments: []string{"lsp-execute-command", "--cwd", `1:\project`, "--content-stdin", "--command", commandFormatDocument, "--arguments-json", `["file:///1:/project/main.ts"]`},
      want:      `LSP format target is not a rooted path: 1:\project\main.ts`,
    },
  } {
    for _, name := range []string{semanticConfigPathEnv, tsgoArgsEnv, tsgoArgsCwdEnv} {
      t.Setenv(name, row.environment[name])
    }
    code, stdout, stderr := runCommandWithStdin(t, "const a = 1\n", append(row.arguments, "--plugins-json", "[]"))
    if want := "@ttsc/lint: " + row.want + "\n"; code != 2 || stdout != "" || stderr != want {
      t.Errorf("%s: code %d, output %q and %q, want 2, none and %q", row.name, code, stdout, stderr, want)
    }
  }
  for _, name := range []string{semanticConfigPathEnv, tsgoArgsEnv, tsgoArgsCwdEnv} {
    t.Setenv(name, "")
  }

  const foreign = "file:///1:/main.ts"
  document := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  editor := residentEditor(t, root)
  // finds sends the request, requires its number of findings, and returns the
  // Program that the host then holds.
  finds := func(step string, findings int, request serveLSPRequest) *program {
    t.Helper()
    request.Verb = "lsp-diagnostics"
    reply := sendEditorRequest(t, editor, request)
    var result lspDiagnosticsResult
    if err := json.Unmarshal(reply.Result, &result); err != nil || reply.Code != 0 || len(result.Document) != findings {
      t.Errorf("%s: code %d, error %q and %s, want %d findings", step, reply.Code, reply.Error, reply.Result, findings)
    }
    return editor.resident.programs.entries[residentProgramKey(editor)]
  }
  first := finds("the project", 1, serveLSPRequest{URI: document})
  if finds("the document on the drive", 0, serveLSPRequest{URI: foreign}) != first {
    t.Error("a question about the document replaced the Program")
  }
  unsaved := []serveOverlay{{URI: foreign, Text: "var b = 1;\n"}}
  if finds("an unsaved text on the drive", 1, serveLSPRequest{URI: document, Overlays: unsaved}) != first {
    t.Error("the unsaved text replaced the Program")
  }
  if finds("a report of the drive", 1, serveLSPRequest{URI: document, Changed: []string{foreign}}) == first {
    t.Error("a reported file that no Program holds needs a load")
  }

  base, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  projects := newCheckServeProjects(base, root)
  defer projects.close()
  for loads, request := range []string{`{}`, `{"changed":["1:\\main.ts"]}`} {
    var out bytes.Buffer
    if err := projects.handle(request, json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var reply serveCheckResponse
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
      t.Fatal(err)
    }
    if reply.Status != 2 || reply.Telemetry.ProgramLoads != loads+1 || !strings.Contains(reply.Stderr, "[no-var]") {
      t.Errorf("check host after %s: %+v, want the finding after %d loads", request, reply, loads+1)
    }
  }
}
