//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestWorkspaceCheckNamesTheFileTheSystemRefuses verifies that a check says so
// when it takes a refused file of a workspace package for a missing one.
//
// Such a file decides which rules lint the package. The check passed over it
// without a word, so a package could be linted by the rules of its importer, or
// not at all, and nothing told the user.
//
//  1. Import a package whose own rules report `debugger`, while those of the
//     importer report `var`. The findings name the rules that were used.
//  2. Put a link to itself in the place of one file, which every system refuses.
//     Require the findings that a missing file gives and one line on the file, in
//     the first check and in a repeated one, and its record for the watch.
//  3. Repair the file without a report of the change, and require the package's
//     own rules without a line.
//  4. Require no line for a file that is missing, a folder and a broken link.
//
// @evidence contracts/testing.md#behavioral-verification A resident check lints real packages, and its output holds both the findings and the line.
// @evidence contracts/testing.md#independent-expectations Each package forbids another statement, so the findings tell whose rules ran. The unrepaired check gives the same findings and no line.
// @evidence contracts/testing.md#distinguishing-cases A refused config, manifest, nested workspace and extended config each change the owner or the rules in another way. A missing config, a folder and a broken link differ from the refused one only in what the system answers.
// @evidence contracts/testing.md#execution-ownership In-process checks over one temporary workspace per row with a supplied package list.
func TestWorkspaceCheckNamesTheFileTheSystemRefuses(t *testing.T) {
  runBesideOthers(t)
  const linted = " are linted, but an unread file may name other rules: read "
  for _, row := range []struct {
    name string
    // file is the path in the package that is changed, by the kind of place.
    file, kind string
    // repair is the text of the file after the repair, "" for no file.
    repair string
    // vars and debuggers count the findings of the importer's and the package's
    // rules.
    vars, debuggers int
    // subject is the path in the package that the line names the sources of.
    subject, state string
  }{
    {name: "every file", debuggers: 1},
    {name: "a refused config", file: "tsconfig.json", kind: "loop", repair: `{"files":["src/index.ts"]}`, vars: 1, state: linted},
    {name: "a missing config", file: "tsconfig.json", vars: 1},
    {name: "a folder for a config", file: "tsconfig.json", kind: "folder", vars: 1},
    {name: "a broken link for a config", file: "tsconfig.json", kind: "broken", vars: 1},
    {name: "a refused manifest", file: "package.json", kind: "loop", repair: `{"name":"api","devDependencies":{"@ttsc/lint":"workspace:*"}}`, state: " are not linted: read "},
    {name: "a refused nested workspace", file: "pnpm-workspace.yaml", kind: "loop", debuggers: 1, state: linted},
    {name: "a refused base", file: "base.json", kind: "loop", repair: `{}`, debuggers: 1, subject: "tsconfig.json", state: linted},
  } {
    t.Run(row.name, func(t *testing.T) {
      t.Parallel()
      root := realProjectPath(t.TempDir())
      app := filepath.Join(root, "app")
      api := filepath.Join(root, "packages", "api")
      writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
      writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["app/src/main.ts"]}`)
      writeFile(t, filepath.Join(app, "package.json"), `{"name":"app"}`)
      writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":true},"files":["src/main.ts"]}`)
      writeFile(t, filepath.Join(app, "src", "main.ts"), `export { apiValue } from "../../packages/api/src/index";`+"\n")
      seedLintRules(t, app, map[string]string{"no-var": "error"})
      writeFile(t, filepath.Join(api, "package.json"), `{"name":"api","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
      config := `{"files":["src/index.ts"]}`
      if row.file == "base.json" {
        config = `{"extends":"./base.json","files":["src/index.ts"]}`
      }
      writeFile(t, filepath.Join(api, "tsconfig.json"), config)
      writeFile(t, filepath.Join(api, "src", "index.ts"), "export var apiValue = 1;\ndebugger;\n")
      seedLintRules(t, api, map[string]string{"no-debugger": "error"})

      file := filepath.Join(api, row.file)
      if row.file != "" {
        if err := os.Remove(file); err != nil && !os.IsNotExist(err) {
          t.Fatal(err)
        }
      }
      switch row.kind {
      case "loop":
        linkDirectory(t, file, file)
      case "broken":
        linkDirectory(t, filepath.Join(root, "gone"), file)
      case "folder":
        if err := os.Mkdir(file, 0o755); err != nil {
          t.Fatal(err)
        }
      }

      opts, err := parseFixtureFlags("check-serve", []string{
        "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
      }, nil, nil)
      if err != nil {
        t.Fatal(err)
      }
      state := workspaceCheckState()
      defer state.close()
      require := func(step string, reply serveCheckResponse, vars, debuggers int, sentence string) {
        t.Helper()
        lines := 0
        if sentence != "" {
          lines = 1
        }
        if strings.Count(reply.Stderr, "[no-var]") != vars || strings.Count(reply.Stderr, "[no-debugger]") != debuggers ||
          strings.Count(reply.Stderr, "the sources of ") != lines || !strings.Contains(reply.Stderr, sentence) {
          t.Fatalf("%s: want %d no-var, %d no-debugger and the line %q:\n%s", step, vars, debuggers, sentence, reply.Stderr)
        }
      }
      sentence := ""
      if row.state != "" {
        sentence = "@ttsc/lint: the sources of " + filepath.Join(api, row.subject) + row.state + file + ": "
      }
      first := state.run(opts, false)
      require("the first check", first, row.vars, row.debuggers, sentence)
      if row.kind != "loop" {
        return
      }
      if got := workspaceInputObservation(first.WorkspaceInputs, file); got != "unavailable" {
        t.Errorf("the watch learns %q of the refused file, want unavailable", got)
      }
      require("a repeated check", state.run(opts, state.apply(serveCheckRequest{Complete: true})), row.vars, row.debuggers, sentence)

      if err := os.Remove(file); err != nil {
        t.Fatal(err)
      }
      if row.repair != "" {
        writeFile(t, file, row.repair)
      }
      require("the check after the repair", state.run(opts, state.apply(serveCheckRequest{Complete: true})), 0, 1, "")
    })
  }
}
