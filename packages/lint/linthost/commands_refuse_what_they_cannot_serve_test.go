package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandsRefuseWhatTheyCannotServe verifies that every command which loads a
// project ends a request it cannot serve with the documented code and a message
// that names the cause.
//
// A host sees a failed command only through its code and its text. A refusal
// without a message, or one that ends as a success, leaves a user with a build
// that did nothing.
//
//  1. Create one clean project beside a config that does not parse, a
//     declaration file and a file no config selects.
//  2. Send every command each malformed value, each unreadable config and each
//     invalid rule option.
//  3. Send transform the files and the output paths it cannot serve.
//  4. Require the code, the named cause and an empty stdout each time.
//
// @evidence contracts/testing.md#behavioral-verification The production commands answer each refused request with the asserted code, message and an empty stdout.
// @evidence contracts/testing.md#independent-expectations The codes 2 and 3 are those the commands document, TypeScript numbers its own config errors TS5083 and TS6046, and each other text names the authored value.
// @evidence contracts/testing.md#distinguishing-cases Malformed flags, payloads, configs and rule options are separate rows for each command. A file outside the Program, a declaration file and two unwritable outputs separate the refusals of transform, whose served request the cases of its outputs own.
// @evidence contracts/testing.md#execution-ownership Command dispatch, config loading and the compiler run in this Go process on an owned temporary project. No installed command starts.
func TestCommandsRefuseWhatTheyCannotServe(t *testing.T) {
  root := seedLintProject(t, "export const value: number = 1;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  source := filepath.Join(root, "src", "main.ts")
  declaration := filepath.Join(root, "src", "ambient.d.ts")
  writeFile(t, declaration, "declare const ambient: string;\n")
  writeFile(t, filepath.Join(root, "src", "outside.ts"), "export const outside = 1;\n")
  writeFile(t, filepath.Join(root, "declared.json"), `{
  "compilerOptions": {"checkers": 1, "skipDefaultLibCheck": true, "target": "ES2022", "module": "commonjs", "rootDir": "src", "outDir": "dist"},
  "files": ["src/main.ts", "src/ambient.d.ts"]
}
`)
  writeFile(t, filepath.Join(root, "malformed.json"), `{"compilerOptions": {"target": "nowhere"}, "files": ["src/main.ts"]}`)
  writeFile(t, filepath.Join(root, "options.config.json"), `{"rules": {"no-param-reassign": ["error", {"props": "yes"}]}}`)
  directory := filepath.Join(root, "occupied")
  if err := os.Mkdir(directory, 0o755); err != nil {
    t.Fatal(err)
  }

  manifest := lintManifest(t)
  every := []string{"check", "fix", "format", "build", "transform"}
  for _, refusal := range []struct {
    name     string
    commands []string
    // arguments come after the ones every request has, so they decide.
    arguments []string
    code      int
    want      string
  }{
    {"a checker count that is no number", every, []string{"--checkers=x"}, 2, `invalid value "x" for flag -checkers`},
    {"compiler arguments that are no JSON", every, []string{"--tsgo-args={"}, 2, "@ttsc/lint: invalid --tsgo-args: "},
    {"a project context that is no JSON", every, []string{"--project-context-json={"}, 2, "@ttsc/lint: invalid --project-context-json: "},
    {"a manifest that is no JSON", every, []string{"--plugins-json={"}, 2, "@ttsc/lint: invalid --plugins-json: "},
    {"an option the rule does not have", every, []string{"--plugins-json=" + lintManifestWithConfig(t, map[string]any{"configFile": "options.config.json"})}, 2, `@ttsc/lint: invalid options for rule "no-param-reassign": `},
    {"a config that does not exist", every, []string{"--tsconfig=absent.json"}, 2, "TS5083"},
    {"a config with an unknown value", every, []string{"--tsconfig=malformed.json"}, 2, "TS6046"},
    {"an observation path below the project", []string{"check"}, []string{"--check-observations-json=observed.json"}, 2, "@ttsc/lint: check observations path must be absolute"},
    {"a state directory below the project", []string{"check"}, []string{"--check-incremental-dir=state"}, 2, "@ttsc/lint: check incremental directory must be absolute"},
    {"an observation path that is a directory", []string{"check"}, []string{"--check-observations-json=" + directory}, 2, "occupied"},
    {"a file no config selects", []string{"transform"}, []string{"--file=src/outside.ts"}, 2, "@ttsc/lint transform: source file not in program: "},
    {"a declaration file", []string{"transform"}, []string{"--tsconfig=declared.json", "--file=" + declaration}, 3, "@ttsc/lint transform: no output produced for "},
    {"an output below a file", []string{"transform"}, []string{"--out=" + filepath.Join(source, "main.js")}, 3, "@ttsc/lint transform: mkdir: "},
    {"an output that is a directory", []string{"transform"}, []string{"--out=" + directory}, 3, "@ttsc/lint transform: write: "},
  } {
    for _, command := range refusal.commands {
      arguments := []string{command, "--cwd", root, "--plugins-json", manifest}
      if command == "transform" {
        arguments = append(arguments, "--file", source)
      }
      code, stdout, stderr := runCommand(t, append(arguments, refusal.arguments...))
      if code != refusal.code || stdout != "" || !diagnosticOutputContains(stderr, refusal.want) {
        t.Errorf("%s of %s: code=%d stdout=%q, want code %d and %q in\n%s", command, refusal.name, code, stdout, refusal.code, refusal.want, stderr)
      }
    }
  }
  if entries, err := os.ReadDir(directory); err != nil || len(entries) != 0 {
    t.Errorf("a refused output left %v (%v)", entries, err)
  }
  siblings, err := os.ReadDir(root)
  if err != nil {
    t.Fatal(err)
  }
  for _, entry := range siblings {
    if strings.HasPrefix(entry.Name(), ".") || entry.Name() == "dist" {
      t.Errorf("a refused request left %s", entry.Name())
    }
  }
}
