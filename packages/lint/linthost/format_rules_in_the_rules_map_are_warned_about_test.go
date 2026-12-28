package linthost

import (
  "path/filepath"
  "testing"
)

// TestFormatRulesInTheRulesMapAreWarnedAbout verifies that a `format/*` key of
// the `rules` map is ignored aloud, as an unknown rule name is.
//
// Only the `format` block configures the formatter. The key was dropped without
// a word, so a config that turned a format rule off there went on formatting.
//
//  1. Turn a format rule off in `rules`, and name one that does not exist, beside
//     a `format` block that wants the rule.
//  2. Run check, fix and format. Require one line for each key, and that format
//     follows the block.
//  3. Take the keys away under a resident check. Require that the next answer
//     warns no more.
//  4. Name an unknown lint rule, and require that format, which runs no lint rule,
//     says nothing. Declare a plugin of the namespace `format`, and require that
//     the key is not taken for a rule that this binary lacks.
//
// @evidence contracts/testing.md#behavioral-verification The three commands and the resident state read one project from disk; their exact stderr and the formatted source are compared.
// @evidence contracts/testing.md#independent-expectations The warnings and the source with its semicolon are authored. The block asks for the semicolon that the ignored key refuses.
// @evidence contracts/testing.md#distinguishing-cases A registered and an unregistered format name read differently, `off` warns like any severity, and a config without such a key stays silent.
// @evidence contracts/testing.md#execution-ownership In-process commands over a temporary project. No binary starts.
func TestFormatRulesInTheRulesMapAreWarnedAbout(t *testing.T) {
  root := seedLintProject(t, "")
  main := filepath.Join(root, "src", "main.ts")
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  configure := func(rules map[string]any) {
    t.Helper()
    seedLintConfig(t, root, map[string]any{"format": map[string]any{"semi": true}, "rules": rules})
  }
  const warnings = "@ttsc/lint: ignoring unknown rule \"format/bogus\"\n" +
    "@ttsc/lint: ignoring rule \"format/semi\" in \"rules\"; only the \"format\" block configures it\n"

  configure(map[string]any{
    "format/bogus": "error",
    "format/semi":  []any{"off", map[string]any{"prefer": "never"}},
  })
  for _, command := range []string{"check", "fix", "format"} {
    writeFile(t, main, "export const value = 1\n")
    if code, _, stderr := runCommand(t, append([]string{command}, args...)); code != 0 || stderr != warnings {
      t.Errorf("%s ends with %d and says %q, want %q", command, code, stderr, warnings)
    }
  }
  assertFileText(t, main, "export const value = 1;\n")

  base, err := parseFixtureFlags("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  state := &residentCheckState{}
  defer state.close()
  if reply := state.run(base, false); reply.Status != 0 || reply.Stderr != warnings {
    t.Errorf("a resident check says %q, want %q", reply.Stderr, warnings)
  }
  configure(map[string]any{})
  if reply := state.run(base, state.apply(serveCheckRequest{})); reply.Status != 0 || reply.Stderr != "" {
    t.Errorf("a resident check says %q after the keys are gone", reply.Stderr)
  }

  configure(map[string]any{"never-existed": "error"})
  if code, _, stderr := runCommand(t, append([]string{"format"}, args...)); code != 0 || stderr != "" {
    t.Errorf("format ends with %d and says %q about a lint rule", code, stderr)
  }

  declared := &ConfigStore{pluginNamespaces: map[string]struct{}{"format": {}}}
  if missingCompiledContributor(declared, &Engine{unknown: []string{"format/semi"}}) {
    t.Error("a format key in the rules map delegates the project")
  }
}
