package main

import (
  "reflect"
  "strings"
  "testing"
)

// TestMainAliasBranches verifies a .cts operand selects build preparation and preserves its argv.
//
// Unknown labels can return the same status two as a failing build. Actual
// preparation distinguishes the build branch and unchanged operand. The full
// call runs from an owned empty directory and requires the missing default
// config cause; project.cts remains a positional operand, not a config selector.
//
//  1. Prepare the literal project.cts argument through the real dispatcher preparation.
//  2. Assert build kind, unchanged singleton argv and successful empty-stream preparation.
//  3. Prepare every other verb, alias and extension and require its command and
//     arguments, or its refusal.
//  4. Run the original argv from an empty owned cwd and require status two plus
//     the default-config absence cause.
//
// @evidence contracts/testing.md#behavioral-verification Actual prepareCommandInvocation selects commandBuild and preserves literal project.cts argv with status zero and empty streams. The full run from an owned empty cwd returns status two and reports tsconfig not found, not inspection of project.cts.
// @evidence contracts/testing.md#independent-expectations Literal build-kind, singleton project.cts and empty preparation streams distinguish alias selection from unknown-command status two. The owned empty cwd independently supplies default-config absence; status two and the literal missing-config cause distinguish that failure without certifying a .cts-file inspection.
// @evidence contracts/testing.md#distinguishing-cases Each verb, each project alias and each accepted extension has a row of its own, beside a missing operand and a JavaScript file that is no command.
// @evidence contracts/testing.md#execution-ownership This same-process Go unit observes actual private production preparation consumed by run, then invokes run with the original argv. Each call has a command of its own; TempDir owns the empty native fixture and testing.Chdir restores cwd. No product child or native artifact is acquired; the full call attempts actual default-config resolution.
func TestMainAliasBranches(t *testing.T) {
  code, out, errOut := captureCommand(t, func(c command) int {
    kind, args, status := c.prepareCommandInvocation([]string{"project.cts"})
    if kind != commandBuild || !reflect.DeepEqual(args, []string{"project.cts"}) {
      t.Fatalf("cts build preparation mismatch: kind=%v args=%#v", kind, args)
    }
    return status
  })
  if code != 0 || out != "" || errOut != "" {
    t.Fatalf("cts preparation status/streams mismatch: code=%d stdout=%q stderr=%q", code, out, errOut)
  }

  for _, c := range []struct {
    args   []string
    kind   cliCommandKind
    want   []string
    refuse string
  }{
    {nil, commandBuild, nil, ""},
    {[]string{"build", "--emit"}, commandBuild, []string{"--emit"}, ""},
    {[]string{"check", "--cwd", "a"}, commandBuild, []string{"--noEmit", "--cwd", "a"}, ""},
    {[]string{"-p", "a.json", "--emit"}, commandBuild, []string{"--tsconfig=a.json", "--emit"}, ""},
    {[]string{"--project", "a.json"}, commandBuild, []string{"--tsconfig=a.json"}, ""},
    {[]string{"--strict", "x"}, commandBuild, []string{"--strict", "x"}, ""},
    {[]string{"a.json", "x"}, commandBuild, []string{"a.json", "x"}, ""},
    {[]string{"a.ts"}, commandBuild, []string{"a.ts"}, ""},
    {[]string{"a.tsx"}, commandBuild, []string{"a.tsx"}, ""},
    {[]string{"a.mts"}, commandBuild, []string{"a.mts"}, ""},
    {[]string{"api-compile", "--cwd", "a"}, commandAPICompile, []string{"--cwd", "a"}, ""},
    {[]string{"api-transform", "--cwd", "a"}, commandAPITransform, []string{"--cwd", "a"}, ""},
    {[]string{"transform-serve", "--cwd", "a"}, commandTransformServe, []string{"--cwd", "a"}, ""},
    {[]string{"-p"}, commandBuild, nil, "requires a path argument"},
    {[]string{"a.js"}, commandBuild, nil, `unknown command "a.js"`},
  } {
    status, _, report := captureCommand(t, func(cmd command) int {
      kind, args, status := cmd.prepareCommandInvocation(c.args)
      if kind != c.kind || len(args) != len(c.want) || len(args) != 0 && !reflect.DeepEqual(args, c.want) {
        t.Errorf("%q: command %v with %q, want %v with %q", c.args, kind, args, c.kind, c.want)
      }
      return status
    })
    if refused := c.refuse != ""; refused != (status == 2) || refused != (report != "") || !strings.Contains(report, c.refuse) {
      t.Errorf("%q: status %d, %q, want the refusal %q", c.args, status, report, c.refuse)
    }
  }

  t.Chdir(t.TempDir())
  code, _, errOut = captureCommand(t, func(c command) int {
    return c.run([]string{"project.cts"})
  })
  if code != 2 {
    t.Fatalf("cts build alias status mismatch: %d", code)
  }
  if !strings.Contains(errOut, "tsconfig not found") {
    t.Fatalf("cts build alias missing-config cause mismatch: %q", errOut)
  }
}
