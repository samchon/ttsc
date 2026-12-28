// The plugins of the website's playground wasm.
//
// Each one implements host.Plugin over the engine its native command uses,
// because a browser starts no process.
package main

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "strings"

  "github.com/samchon/ttsc/packages/lint/linthost"
  "github.com/samchon/ttsc/packages/wasm/host"
)

// playgroundPlugins lists what both entries register.
func playgroundPlugins() []host.Plugin {
  return []host.Plugin{lintPlugin{}, typiaPlugin{}}
}

// lintPlugin runs the real `@ttsc/lint` engine inside the playground wasm by
// forwarding subcommands to `linthost.Main`. The host built `args` from the
// JS options object (e.g. `--cwd=/work --tsconfig=tsconfig.json`); we
// reassemble them into the same shape `@ttsc/lint <command> ...` consumes
// when run as a CLI binary.
type lintPlugin struct{}

func (lintPlugin) Name() string { return "@ttsc/lint" }

func (lintPlugin) Run(invocation *host.PluginInvocation) int {
  return runLint(invocation, os.TempDir())
}

// runLint lints with the playground's rules, which it keeps under temp while it
// runs.
func runLint(invocation *host.PluginInvocation, temp string) int {
  command := invocation.Command
  if command == "" {
    command = "check"
  }
  args, release, err := ensureLintConfig(invocation.Args, temp)
  if err != nil {
    fmt.Fprintf(invocation.Stderr, "@ttsc/lint: write the playground rules: %v\n", err)
    return 2
  }
  defer release()
  dispatch := append([]string{command}, args...)
  return linthost.MainWithFiles(dispatch, invocation.Stdout, invocation.Stderr, invocation.Files)
}

// ensureLintConfig selects the playground's rules unless the caller supplied a
// `--plugins-json`. The engine reads rules from a config file only, and a
// playground project has none, so they are written to a directory of their own
// under parent. release removes it.
func ensureLintConfig(args []string, parent string) (selected []string, release func(), err error) {
  for _, arg := range args {
    if arg == "--plugins-json" || strings.HasPrefix(arg, "--plugins-json=") {
      return args, func() {}, nil
    }
  }
  // A browser starts without a temp directory. MkdirTemp reports a parent that
  // cannot be made.
  _ = os.MkdirAll(parent, 0o755)
  directory, err := os.MkdirTemp(parent, "ttsc-playground-lint-")
  release = func() { _ = os.RemoveAll(directory) }
  location := filepath.Join(directory, "lint.config.json")
  // Strings in maps always encode.
  config, _ := json.Marshal(map[string]any{
    "rules":  playgroundLintRules,
    "format": map[string]any{"severity": "off"},
  })
  if err == nil {
    err = os.WriteFile(location, config, 0o644)
  }
  if err != nil {
    release()
    return nil, nil, err
  }
  payload, _ := json.Marshal([]map[string]any{{
    "name":   "@ttsc/lint",
    "stage":  "check",
    "config": map[string]any{"configFile": location},
  }})
  return append(slices.Clone(args), "--plugins-json="+string(payload)), release, nil
}

// playgroundLintRules is the default rule severity map the playground turns
// on. Tracks the most-loved rules in the recommended preset so the first
// `console.log` smoke test surfaces real diagnostics instead of falling
// silent when the user pastes a snippet.
var playgroundLintRules = map[string]any{
  "no-var":                      "error",
  "prefer-const":                "error",
  "eqeqeq":                      "error",
  "no-debugger":                 "error",
  "no-empty":                    "error",
  "no-constant-condition":       "error",
  "no-duplicate-case":           "error",
  "no-dupe-keys":                "error",
  "no-self-compare":             "error",
  "no-template-curly-in-string": "warn",
  "no-throw-literal":            "warn",
  "no-useless-escape":           "error",
  "typescript/prefer-as-const":  "error",
}
