package linthost

import (
  "io"
  "os"
  "path/filepath"
  "testing"
)

// TestFormatPassesOverSettledTexts verifies a format command neither parses nor
// walks a text that an earlier command already found settled.
//
//  1. Format a project with an unformatted, a formatted and a broken file. The
//     second command reads the first two and parses only the broken one, whose
//     errors it has to print again.
//  2. Edit one file. Only that file and the broken one are parsed. Give one file
//     the settled text of another. It is parsed, as its name can decide its
//     format.
//  3. Add a lint rule. Every answer counts. Change a format option. None does.
//     Run under a generated config that stands for the user's. It uses the
//     answers of the user's config.
//  4. Damage the stored answers, then give them another build's header. Each
//     time every file is parsed again.
//
// @evidence contracts/testing.md#behavioral-verification The format command runs through its own entry on real files, and its work record counts the files it knew, parsed, walked and wrote in each run.
// @evidence contracts/testing.md#independent-expectations The authored quotes and semicolons decide each text. The counts follow from the inputs: an edit takes one more parse and a confirming walk, a broken text two readings and no walk.
// @evidence contracts/testing.md#distinguishing-cases The edited, the formatted and the broken file separate a known text from one that must be read again. A changed option, a cut file and a foreign header each make every earlier answer void, with the source texts unchanged.
// @evidence contracts/testing.md#execution-ownership The stored file is the subject, so three small sources and an empty installation stand in a folder the test removes. No Program, build or process runs.
func TestFormatPassesOverSettledTexts(t *testing.T) {
  root := t.TempDir()
  if err := os.MkdirAll(filepath.Join(root, "node_modules"), 0o755); err != nil {
    t.Fatal(err)
  }
  main, other := filepath.Join(root, "main.ts"), filepath.Join(root, "other.ts")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["main.ts","other.ts","broken.ts"]}`)
  writeFile(t, main, "const a = 'x'\n")
  writeFile(t, other, "const b = \"y\";\n")
  writeFile(t, filepath.Join(root, "broken.ts"), "const c = 'z'\nconst = ;\n")
  seedLintConfig(t, root, map[string]any{"format": map[string]any{}})

  var work formatWork
  process := &lintProcess{wrapHost: shareFixtureLibraries, formatWork: &work}
  manifest := lintManifest(t)
  format := func(step string, want formatWork) {
    t.Helper()
    work = formatWork{}
    code := process.runFormatWithIO([]string{
      "--cwd", root, "--tsconfig", "tsconfig.json", "--plugins-json", manifest,
    }, io.Discard, io.Discard)
    if code != 2 {
      t.Fatalf("%s: code %d, want 2 for the broken file", step, code)
    }
    if work != want {
      t.Fatalf("%s: work %+v, want %+v", step, work, want)
    }
  }

  format("first run", formatWork{Loaded: 3, Walks: 3, Parsed: 2, Written: 1})
  assertFileText(t, main, "const a = \"x\";\n")
  format("nothing changed", formatWork{Loaded: 1, Known: 2, Parsed: 1})

  writeFile(t, other, "const b = 'w'\n")
  format("one edit", formatWork{Loaded: 2, Known: 1, Walks: 2, Parsed: 2, Written: 1})
  assertFileText(t, other, "const b = \"w\";\n")
  writeFile(t, other, "const a = \"x\";\n")
  format("the text of another file", formatWork{Loaded: 2, Known: 1, Walks: 1, Parsed: 1})

  seedLintConfig(t, root, map[string]any{"format": map[string]any{}, "rules": map[string]any{"no-var": "error"}})
  format("a lint rule", formatWork{Loaded: 1, Known: 2, Parsed: 1})
  seedLintConfig(t, root, map[string]any{"format": map[string]any{"semi": false}})
  format("another option", formatWork{Loaded: 3, Walks: 4, Parsed: 3, Written: 2})
  assertFileText(t, main, "const a = \"x\"\n")
  format("the option again", formatWork{Loaded: 1, Known: 2, Parsed: 1})

  writeFile(t, filepath.Join(root, "wrapper.json"), `{"extends":"./tsconfig.json"}`)
  opts, err := parseSubcommandFlagsWithIO("format", []string{
    "--cwd", root, "--tsconfig", "wrapper.json", "--plugins-json", manifest,
  }, io.Discard, io.Discard)
  if err != nil {
    t.Fatal(err)
  }
  opts.process = process
  opts.semanticConfigPath, opts.noEmit = filepath.Join(root, "tsconfig.json"), true
  work = formatWork{}
  if code := runFormat(opts, io.Discard, io.Discard); code != 2 || work != (formatWork{Loaded: 1, Known: 2, Parsed: 1}) {
    t.Fatalf("a generated wrapper: code %d, work %+v, want the answers of the config it stands for", code, work)
  }

  stored, err := filepath.Glob(filepath.Join(root, "node_modules", ".cache", "ttsc", "temp", "ttsc-formats", "*"))
  if err != nil || len(stored) != 1 {
    t.Fatalf("stored answers = %v, %v; want one file", stored, err)
  }
  body, err := os.ReadFile(stored[0])
  if err != nil {
    t.Fatal(err)
  }
  foreign := append([]byte{body[0] ^ 1}, body[1:]...)
  for name, damaged := range map[string][]byte{"cut": body[:len(body)-1], "foreign": foreign, "empty": nil} {
    if err := os.WriteFile(stored[0], damaged, 0o600); err != nil {
      t.Fatal(err)
    }
    format(name, formatWork{Loaded: 3, Walks: 2, Parsed: 1})
    format(name+" repaired", formatWork{Loaded: 1, Known: 2, Parsed: 1})
  }
}
