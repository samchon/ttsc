package main

import (
  "bytes"
  "encoding/json"
  "io"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type nextSourceRequest func() (io.Reader, error)

func (next nextSourceRequest) Read(dst []byte) (int, error) {
  reader, err := next()
  if err != nil {
    return 0, err
  }
  return reader.Read(dst)
}

// TestAPITransformResident verifies that the resident host answers as the
// one-shot command does: with the original formatting, the compiler diagnostics
// and the same options for its load.
//
// The host builds its load options apart from the command, so an option it lacks
// changes an answer only for the projects that depend on it.
//
//  1. Ask twice for one project, then certify an edit that breaks a type.
//  2. Ask for a project that needs a forwarded flag and noEmit, for one whose
//     config does not parse, and with an authored config name no load accepts.
//  3. Compare every envelope with the one-shot command's.
//
// @evidence contracts/testing.md#behavioral-verification Three framed requests pass through the real CLI dispatch and the TypeScript compiler.
// @evidence contracts/testing.md#independent-expectations The one-shot command supplies the full source envelope and the unchanged second request needs no new parse.
// @evidence contracts/testing.md#distinguishing-cases Irregular spacing and a comment distinguish original source from printer output. The unchanged request and a type-breaking edit must both agree with the one-shot command.
// @evidence contracts/testing.md#execution-ownership Each call has a command of its own, and the test owns its temporary project. EOF releases the resident host.
func TestAPITransformResident(t *testing.T) {
  root := t.TempDir()
  writeCommandProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"types":[]},"files":["a.ts"]}`)
  writeCommandProjectFile(t, root, "a.ts", "export   const a:number=1; // retained\n")
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
  status, expected, diagnostics := captureCommand(t, func(c command) int { return c.runAPITransform(args) })
  if status != 0 {
    t.Fatalf("one-shot: %d %s %s", status, expected, diagnostics)
  }
  frame, err := json.Marshal(map[string]any{"nonce": "test", "args": args})
  if err != nil {
    t.Fatal(err)
  }
  var step int
  var edited string
  code, out, stderrText := captureCommand(t, func(c command) int {
    c.stdin = io.MultiReader(strings.NewReader(strings.Repeat(string(frame)+"\n", 2)), nextSourceRequest(func() (io.Reader, error) {
      if step != 0 {
        return nil, io.EOF
      }
      step++
      lines := strings.Split(strings.TrimSpace(c.stdout.(*bytes.Buffer).String()), "\n")
      if len(lines) != 4 {
        t.Fatalf("missing initial replies: %d", len(lines))
      }
      var previous struct{ Generation string }
      if err := json.Unmarshal([]byte(lines[3]), &previous); err != nil {
        t.Fatal(err)
      }
      writeCommandProjectFile(t, root, "a.ts", "export const a:number='bad';\n")
      code, cold, _ := captureCommand(t, func(c command) int { return c.runAPITransform(args) })
      if code != 2 {
        t.Fatalf("cold error status %d", code)
      }
      edited = strings.TrimSpace(cold)
      request, err := json.Marshal(map[string]any{"nonce": "edit", "args": args, "generation": previous.Generation, "changed": []string{filepath.Join(root, "a.ts")}, "complete": true})
      return strings.NewReader(string(request) + "\n"), err
    }))
    return c.run([]string{"transform-serve"})
  })
  lines := strings.Split(strings.TrimSpace(out), "\n")
  if code != 0 || len(lines) != 6 {
    t.Fatalf("serve: %d lines=%d %s", code, len(lines), stderrText)
  }
  for i, want := range []string{strings.TrimSpace(expected), strings.TrimSpace(expected), edited} {
    if lines[i*2] != want {
      t.Fatalf("generation %d differs from api-transform", i)
    }
    var reply struct {
      Status     int
      Generation string
      Telemetry  struct{ ParsedFiles, ProgramLoads, CheckedFiles int }
    }
    if err := json.Unmarshal([]byte(lines[i*2+1]), &reply); err != nil {
      t.Fatal(err)
    }
    if i < 2 {
      if reply.Status != 0 || reply.Generation == "" || (i == 0) == (reply.Telemetry.ParsedFiles == 0) {
        t.Fatalf("generation %d: %s", i, lines[i*2+1])
      }
    } else if reply.Status != 2 || reply.Telemetry.ProgramLoads != 0 || reply.Telemetry.ParsedFiles != 1 || reply.Telemetry.CheckedFiles != 1 {
      t.Fatalf("edit: %s", lines[i*2+1])
    }
  }

  // Each project fails only under the options its load must carry: a forwarded
  // flag, an extension that needs noEmit, and a config that does not parse. The
  // last request names an authored config that no load accepts.
  var frames strings.Builder
  request := func(fields map[string]any) {
    t.Helper()
    if err := json.NewEncoder(&frames).Encode(fields); err != nil {
      t.Fatal(err)
    }
  }
  var oneShot []string
  for name, c := range map[string]struct {
    config, forwarded, reported string
  }{
    "forwarded": {`{"compilerOptions":{"lib":["es5"],"types":[],"module":"esnext","moduleResolution":"bundler","allowImportingTsExtensions":true},"files":["a.ts"]}`, `["--noUnusedLocals"]`, `"code":6133`},
    "recovery":  {`{"extends":"./missing.json","files":["a.ts"]}`, `[]`, `"missing.json"`},
  } {
    folder := filepath.Join(root, name)
    writeCommandProjectFile(t, folder, "tsconfig.json", c.config)
    writeCommandProjectFile(t, folder, "a.ts", "const unused = 1;\nexport {};\n")
    args := []string{"--cwd", folder, "--tsconfig", "tsconfig.json", "--tsgo-args", c.forwarded}
    status, envelope, _ := captureCommand(t, func(cmd command) int { return cmd.runAPITransform(args) })
    if status != 2 || !strings.Contains(envelope, c.reported) || strings.Contains(envelope, "allowImportingTsExtensions") {
      t.Fatalf("%s: one-shot %d %s", name, status, envelope)
    }
    oneShot = append(oneShot, strings.TrimSpace(envelope))
    request(map[string]any{"nonce": name, "args": args, "project": name})
  }
  request(map[string]any{"nonce": "authored", "args": args, "environment": map[string]string{driver.SemanticConfigPathEnv: "authored.json"}})
  code, out, stderrText = captureCommand(t, func(c command) int {
    c.stdin = strings.NewReader(frames.String())
    return c.run([]string{"transform-serve"})
  })
  lines = strings.Split(strings.TrimSpace(out), "\n")
  if code != 0 || len(lines) != 5 || lines[0] != oneShot[0] || lines[2] != oneShot[1] {
    t.Fatalf("serve: %d, %q, want the envelopes %q", code, lines, oneShot)
  }
  if !strings.Contains(lines[4], `"status":2`) || !strings.Contains(stderrText, "ttsc api-transform: ") || !strings.Contains(stderrText, "authored.json") {
    t.Fatalf("an authored config that is not absolute: %s %s", lines[4], stderrText)
  }
}
