package linthost

import (
  "bytes"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "sync"
  "testing"
)

// TestRunWithIOIsolatesConcurrentCommandStreams verifies concurrent command
// invocations read only their supplied stdin and write only to their supplied
// stdout and stderr writers without mutating process-global stdio streams.
//
// Command tests previously swapped os.Stdin, os.Stdout, and os.Stderr around
// each invocation, which prevented safe parallel execution and risked stream
// cross-contamination. Threading explicit readers and writers through runWithIO
// makes every command family stream-isolated even under concurrent dispatch.
//
//  1. Seed isolated project fixtures and capture the initial os.Stdin,
//     os.Stdout, and os.Stderr pointers.
//  2. Launch concurrent runWithIO calls spanning stdout JSON commands,
//     stdin-fed lsp-execute-command buffers, diagnostic stderr commands, and
//     nil-stream calls from a shared start gate, with MainWithIO calls of the
//     browser host among them.
//  3. Assert each invocation produced only its expected exit code and stream
//     contents and left process-global os.Stdin, os.Stdout, and os.Stderr
//     unchanged.
//
// @evidence contracts/testing.md#behavioral-verification Concurrent runWithIO invocations across version, check, fix, format, project-inputs, graph-nodes, lsp-hints, lsp-command-ids, lsp-code-action-kinds, and two distinct stdin-fed lsp-execute-command buffers, and MainWithIO invocations across every browser verb, a refused native verb and no verb, each observe only their own exit status, stdout, and stderr without mutating os.Stdin, os.Stdout, or os.Stderr.
// @evidence contracts/testing.md#independent-expectations Authored source violations, distinct stdin buffer identifiers, unknown command name, unsupported --emit flag errors, and JSON schema expectations independently determine each worker's expected exit status and stream contents.
// @evidence contracts/testing.md#distinguishing-cases Pairs stdout-producing JSON commands, stderr-producing diagnostic and flag-error commands, two distinct --content-stdin format buffers, and nil-stream invocations in the same concurrent burst so any fallback to process-global stdio or cross-stream leakage fails.
// @evidence contracts/testing.md#execution-ownership Runs the real in-process runWithIO and MainWithIO dispatchers directly over seeded temporary projects and in-memory bytes.Buffer/strings.Reader streams; no CLI child process or global stdio swap is used.
func TestRunWithIOIsolatesConcurrentCommandStreams(t *testing.T) {
  manifest := lintManifest(t)

  checkRoot := seedLintProject(t, "var concurrentViolation = 1;\nJSON.stringify(concurrentViolation);\nexport {};\n")
  seedLintRules(t, checkRoot, map[string]string{"no-var": "error"})

  cleanRoot := seedLintProject(t, "export const cleanValue = 1;\n")
  seedLintRules(t, cleanRoot, map[string]string{"no-var": "error"})

  formatRoot := seedLintProject(t, "const onDisk = 0;\n")
  seedLintConfig(t, formatRoot, map[string]any{
    "format": map[string]any{"semi": true},
    "rules":  map[string]any{},
  })
  formatTarget := filepath.Join(formatRoot, "src", "main.ts")
  formatURI := lintTestFileURI(t, formatTarget)
  formatArgsJSON, err := json.Marshal([]string{formatURI})
  if err != nil {
    t.Fatalf("marshal format args: %v", err)
  }

  type workerCase struct {
    name  string
    args  []string
    stdin string
    nilIO bool
    // browser enters through MainWithIO, which has no stdin.
    browser bool
    check   func(code int, stdout, stderr string) error
  }

  const (
    bufferAlpha = "const alphaBuffer = 1\n"
    wantAlpha   = "const alphaBuffer = 1;\n"
    bufferBeta  = "const betaBuffer = 2\n"
    wantBeta    = "const betaBuffer = 2;\n"
  )

  verifyFormatEdit := func(source, want string) func(int, string, string) error {
    return func(code int, stdout, stderr string) error {
      if code != 0 || stderr != "" {
        return fmt.Errorf("code=%d stderr=%q stdout=%q", code, stderr, stdout)
      }
      var edit lspWorkspaceEdit
      if err := json.Unmarshal([]byte(stdout), &edit); err != nil {
        return fmt.Errorf("decode workspace edit: %v\n%s", err, stdout)
      }
      edits := edit.Changes[formatURI]
      if len(edits) == 0 {
        return fmt.Errorf("missing edits for %q: %#v", formatURI, edit)
      }
      applied := applyLSPWorkspaceEditForTest(t, source, edits)
      if applied != want {
        return fmt.Errorf("formatted=%q want=%q", applied, want)
      }
      return nil
    }
  }

  cases := []workerCase{
    {
      name: "version",
      args: []string{"version"},
      check: func(code int, stdout, stderr string) error {
        if code != 0 || stderr != "" || !strings.HasPrefix(stdout, "@ttsc/lint ") {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
    {
      name: "unknown-command",
      args: []string{"unknown-concurrent-verb"},
      check: func(code int, stdout, stderr string) error {
        if code != 2 || stdout != "" || !strings.Contains(stderr, `unknown command "unknown-concurrent-verb"`) {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
    {
      name: "lsp-command-ids",
      args: []string{"lsp-command-ids"},
      check: func(code int, stdout, stderr string) error {
        if code != 0 || stderr != "" {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        var ids []string
        if err := json.Unmarshal([]byte(stdout), &ids); err != nil || len(ids) == 0 {
          return fmt.Errorf("invalid command ids: err=%v ids=%v stdout=%q", err, ids, stdout)
        }
        return nil
      },
    },
    {
      name: "lsp-code-action-kinds",
      args: []string{"lsp-code-action-kinds"},
      check: func(code int, stdout, stderr string) error {
        if code != 0 || stderr != "" {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        var kinds []string
        if err := json.Unmarshal([]byte(stdout), &kinds); err != nil || len(kinds) == 0 {
          return fmt.Errorf("invalid action kinds: err=%v kinds=%v stdout=%q", err, kinds, stdout)
        }
        return nil
      },
    },
    {
      name: "check-violation",
      args: []string{"check", "--cwd", checkRoot, "--plugins-json", manifest},
      check: func(code int, stdout, stderr string) error {
        if code != 2 || stdout != "" || !strings.Contains(stderr, "[no-var]") {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
    {
      name: "fix-rejects-emit",
      args: []string{"fix", "--emit"},
      check: func(code int, stdout, stderr string) error {
        if code != 2 || stdout != "" || !strings.Contains(stderr, "@ttsc/lint fix: --emit is not supported") {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
    {
      name: "format-rejects-emit",
      args: []string{"format", "--emit"},
      check: func(code int, stdout, stderr string) error {
        if code != 2 || stdout != "" || !strings.Contains(stderr, "@ttsc/lint format: --emit is not supported") {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
    {
      name: "project-inputs",
      args: []string{"project-inputs", "--cwd", cleanRoot, "--plugins-json", manifest},
      check: func(code int, stdout, stderr string) error {
        if code != 0 || stderr != "" {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        var payload map[string]any
        if err := json.Unmarshal([]byte(stdout), &payload); err != nil || payload["root"] == nil {
          return fmt.Errorf("invalid project-inputs JSON: err=%v stdout=%q", err, stdout)
        }
        return nil
      },
    },
    {
      name: "graph-nodes",
      args: []string{"graph-nodes", "--cwd", cleanRoot, "--plugins-json", manifest},
      check: func(code int, stdout, stderr string) error {
        if code != 0 || stderr != "" || strings.TrimSpace(stdout) != "[]" {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
    {
      name: "lsp-hints",
      args: []string{"lsp-hints", "--cwd", cleanRoot, "--plugins-json", manifest},
      check: func(code int, stdout, stderr string) error {
        if code != 0 || stderr != "" || strings.TrimSpace(stdout) != "[]" {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
    {
      name: "lsp-format-buffer-alpha",
      args: []string{
        "lsp-execute-command",
        "--cwd", formatRoot,
        "--plugins-json", manifest,
        "--command", commandFormatDocument,
        "--arguments-json", string(formatArgsJSON),
        "--content-stdin",
      },
      stdin: bufferAlpha,
      check: verifyFormatEdit(bufferAlpha, wantAlpha),
    },
    {
      name: "lsp-format-buffer-beta",
      args: []string{
        "lsp-execute-command",
        "--cwd", formatRoot,
        "--plugins-json", manifest,
        "--command", commandFormatDocument,
        "--arguments-json", string(formatArgsJSON),
        "--content-stdin",
      },
      stdin: bufferBeta,
      check: verifyFormatEdit(bufferBeta, wantBeta),
    },
    {
      name:  "nil-streams-version",
      args:  []string{"version"},
      nilIO: true,
      check: func(code int, stdout, stderr string) error {
        if code != 0 || stdout != "" || stderr != "" {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
    {
      name:  "nil-streams-unknown",
      args:  []string{"unknown-nil-verb"},
      nilIO: true,
      check: func(code int, stdout, stderr string) error {
        if code != 2 || stdout != "" || stderr != "" {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    },
  }
  for _, browser := range []struct {
    name           string
    args           []string
    nilIO          bool
    code           int
    stdout, stderr string
  }{
    {name: "browser-version", args: []string{"version"}, stdout: "@ttsc/lint "},
    {name: "browser-no-command", code: 2, stderr: "command required (expected check|build|transform|version)"},
    {name: "browser-refused-verb", args: []string{"fix"}, code: 2, stderr: `command "fix" is unavailable in the browser host`},
    {name: "browser-check", args: []string{"check", "--cwd", checkRoot, "--plugins-json", manifest}, code: 2, stderr: "[no-var]"},
    {name: "browser-build", args: []string{"build", "--noEmit", "--cwd", checkRoot, "--plugins-json", manifest}, code: 2, stderr: "[no-var]"},
    {name: "browser-transform", args: []string{"transform", "--cwd", cleanRoot, "--plugins-json", manifest, "--file", "src/main.ts"}, stdout: "cleanValue = 1"},
    {name: "browser-nil-streams-version", args: []string{"version"}, nilIO: true},
    {name: "browser-nil-streams-refused", args: []string{"fix"}, nilIO: true, code: 2},
  } {
    cases = append(cases, workerCase{
      name:    browser.name,
      args:    browser.args,
      nilIO:   browser.nilIO,
      browser: true,
      check: func(code int, stdout, stderr string) error {
        // A stream without an expected text must stay empty.
        if code != browser.code ||
          (stdout == "") != (browser.stdout == "") || !strings.Contains(stdout, browser.stdout) ||
          (stderr == "") != (browser.stderr == "") || !strings.Contains(stderr, browser.stderr) {
          return fmt.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
        }
        return nil
      },
    })
  }

  type workerResult struct {
    code   int
    stdout string
    stderr string
  }

  initialStdin, initialStdout, initialStderr := os.Stdin, os.Stdout, os.Stderr

  results := make([]workerResult, len(cases))
  start := make(chan struct{})
  var wg sync.WaitGroup
  wg.Add(len(cases))
  for i, tc := range cases {
    go func() {
      defer wg.Done()
      <-start
      if tc.nilIO {
        if tc.browser {
          results[i] = workerResult{code: MainWithIO(tc.args, nil, nil)}
        } else {
          results[i] = workerResult{code: fixtureProcess.runWithIO(tc.args, nil, nil, nil)}
        }
        return
      }
      var stdout, stderr bytes.Buffer
      var code int
      switch {
      case tc.browser:
        code = MainWithIO(tc.args, &stdout, &stderr)
      case tc.stdin != "":
        code = fixtureProcess.runWithIO(tc.args, strings.NewReader(tc.stdin), &stdout, &stderr)
      default:
        code = fixtureProcess.runWithIO(tc.args, nil, &stdout, &stderr)
      }
      results[i] = workerResult{
        code:   code,
        stdout: stdout.String(),
        stderr: stderr.String(),
      }
    }()
  }
  close(start)
  wg.Wait()

  if os.Stdin != initialStdin || os.Stdout != initialStdout || os.Stderr != initialStderr {
    t.Fatalf("runWithIO mutated process-global stdio pointers")
  }
  for i, tc := range cases {
    res := results[i]
    if err := tc.check(res.code, res.stdout, res.stderr); err != nil {
      t.Errorf("concurrent worker %q failed: %v", tc.name, err)
    }
  }
}
