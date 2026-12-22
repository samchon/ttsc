package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandFixRefusesAFormatThatDamagesItsFile verifies that ttsc fix keeps
// what a file says when it formats, because it writes the edits of the same
// format rules as ttsc format.
//
//  1. Give one pass lint fixes and format edits of the same file. Require the
//     lint fixes alone, and the format once no lint fix changes the text.
//  2. Let a format edit drop a comment or break the syntax. Require that it is
//     refused and that the edits of another file stay.
//  3. Let a contributor's format rule drop the comment, and require its edit.
//  4. Run the command over a file that a format rule breaks. Require the source,
//     the report and exit code 2, though the finding is a warning.
//
// @evidence contracts/testing.md#behavioral-verification The function that selects the edits of each pass gets findings of parsed files, and the command writes a project.
// @evidence contracts/testing.md#independent-expectations Every edit is written by hand, so the grammar decides which one damages its file.
// @evidence contracts/testing.md#distinguishing-cases The same dropped comment is refused from a built-in rule and kept from a contributor's. A lint fix that changes nothing does not hold the format back.
// @evidence contracts/testing.md#execution-ownership The selection stays in memory, and one command runs in this process.
func TestCommandFixRefusesAFormatThatDamagesItsFile(t *testing.T) {
  runBesideOthers(t)
  const source = "a /* b */\n"
  semi, foreign := formatSemi{}.Name(), breakingFormatRule{}.Name()
  lint := &Finding{Rule: "no-var", Fix: []TextEdit{{Pos: 0, End: 1, Text: "c"}}}
  idle := &Finding{Rule: "no-var", Fix: []TextEdit{{Pos: 0, End: 1, Text: "a"}}}
  layout := &Finding{Rule: semi, IsFormat: true, Fix: []TextEdit{{Pos: 1, End: 1, Text: ";"}}}
  drop := &Finding{Rule: semi, IsFormat: true, Fix: []TextEdit{{Pos: 1, End: 9}}}
  open := &Finding{Rule: semi, IsFormat: true, Fix: []TextEdit{{Pos: 0, End: 0, Text: "("}}}
  allowed := &Finding{Rule: foreign, IsFormat: true, Fix: []TextEdit{{Pos: 1, End: 9}}}
  for _, row := range []struct {
    name           string
    findings, want []*Finding
    damage         string
  }{
    {name: "lint fixes first", findings: []*Finding{layout, lint}, want: []*Finding{lint}},
    {name: "format alone", findings: []*Finding{layout}, want: []*Finding{layout}},
    {name: "a lint fix without a change", findings: []*Finding{idle, layout}, want: []*Finding{layout}},
    {name: "lost comment", findings: []*Finding{drop}, damage: changedContent},
    {name: "broken syntax", findings: []*Finding{open}, damage: brokenSyntax},
    {name: "a contributor's edit", findings: []*Finding{allowed}, want: []*Finding{allowed}},
  } {
    file, other := parseSourceText(t, "/project/a.ts", source), parseSourceText(t, "/project/b.ts", source)
    for _, finding := range row.findings {
      finding.File = file
    }
    beside := &Finding{Rule: semi, IsFormat: true, File: other, Fix: layout.Fix}
    chosen, refused := fixesOfPass(append(row.findings[:len(row.findings):len(row.findings)], beside), 2)
    want := append(row.want[:len(row.want):len(row.want)], beside)
    same := len(chosen) == len(want)
    for i := 0; same && i < len(want); i++ {
      same = chosen[i] == want[i]
    }
    if !same {
      t.Errorf("%s: %d findings are applied, want %d", row.name, len(chosen), len(want))
    }
    if row.damage == "" {
      if len(refused) != 0 {
        t.Errorf("%s: refused %+v", row.name, refused)
      }
    } else if len(refused) != 1 || refused[0].path != "/project/a.ts" || !strings.HasPrefix(refused[0].damage, row.damage) {
      t.Errorf("%s: refused %+v, want %q for a.ts", row.name, refused, row.damage)
    }
  }

  root := t.TempDir()
  main := filepath.Join(root, "main.ts")
  const broken = "const broken = 1;\n"
  writeFile(t, filepath.Join(root, "tsconfig.json"),
    `{"compilerOptions":{"target":"ES2022","lib":["es5"],"types":[],"skipLibCheck":true,"module":"commonjs"},"files":["main.ts"]}`)
  writeFile(t, main, broken)
  seedLintRules(t, root, map[string]string{foreign: "warning"})
  code, _, stderr := runCommand(t, []string{"fix", "--cwd", root, "--plugins-json", lintManifest(t)})
  if code != 2 || strings.Count(stderr, "main.ts with ["+foreign+"] "+brokenSyntax+"; the file was left as it was") != 1 {
    t.Errorf("code=%d stderr=%q, want 2 and the refused file once", code, stderr)
  }
  assertFileText(t, main, broken)
}
