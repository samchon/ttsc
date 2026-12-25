package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandFormatRunsTheLoopItsRulesNeed verifies the whole format command for
// every way it can end, with rules that read one file and with a contributor's
// rules that read types and project results.
//
//  1. Give the command a small project, its flags and its configuration file.
//  2. Require the exit code, the exact output, a named reason on stderr and the
//     text of every file.
//  3. Require only the builtin rules to take the loop without a type graph.
//
// @evidence contracts/testing.md#behavioral-verification The command's own entry reads its flags and configuration, chooses its loop and reports. The rows read what it leaves on disk.
// @evidence contracts/testing.md#independent-expectations Every text, count and code is authored in the table. A UTF-16 file with an odd last byte is one that no write can restore, so its edit has to fail.
// @evidence contracts/testing.md#distinguishing-cases A broken file stands beside one that needs edits in both loops, and holds a quote that an edit would change. A quiet run differs from a verbose one in its output alone. The contributor's rule needs an inferred type, which the loop without a type graph cannot give. The imported file of another project needs an edit and must not get it.
// @evidence contracts/testing.md#execution-ownership Loading and writing a project is the command's contract, so each row owns a few small files in a folder the test removes. No build or process runs. Other tests count the calls of the contributor's project rule, so the test stays sequential.
func TestCommandFormatRunsTheLoopItsRulesNeed(t *testing.T) {
  const (
    plain   = "const a = 'x'\n"
    settled = "const a = \"x\";\n"
    broken  = "const b = 'y'\nconst = ;\n"
    staged  = "import { imported } from \"./dep\";\nconst value = imported;\nconst bufferOnly = \"FIRST\";\n"
    dep     = "export let imported = 1;\n"
  )
  final := strings.Replace(staged, "FIRST", "FINAL", 1)
  odd := "\xFF\xFE"
  for i := range len(plain) {
    odd += plain[i:i+1] + "\x00"
  }
  odd += " "
  builtin := map[string]any{"format": map[string]any{}}
  contributed := map[string]any{"format": map[string]any{}, "rules": map[string]any{
    dirtyBufferFormatContributorName: "error", dirtyBufferFormatProjectName: "error",
  }}

  for _, c := range []struct {
    name string
    // config is absent when nil.
    config any
    args   []string
    files  map[string]string
    // want holds the files that change.
    want   map[string]string
    code   int
    stdout string
    stderr string
    // alone requires the loop without a type graph.
    alone bool
    // outside is a file the project imports and does not select.
    outside string
  }{
    {
      name: "builtin rules", config: builtin, alone: true,
      files: map[string]string{"main.ts": plain}, want: map[string]string{"main.ts": settled},
    },
    {
      name: "no configuration file", alone: true,
      files: map[string]string{"main.ts": plain}, want: map[string]string{"main.ts": settled},
    },
    {
      name: "builtin rules, verbose", config: builtin, args: []string{"--verbose"}, alone: true,
      files: map[string]string{"main.ts": plain}, want: map[string]string{"main.ts": settled},
      stdout: "@ttsc/lint: formatted=2 edits\n",
    },
    {
      name: "builtin rules, verbose without an edit", config: builtin, args: []string{"--verbose"}, alone: true,
      files: map[string]string{"main.ts": settled},
    },
    {
      name: "builtin rules beside a broken file", config: builtin, args: []string{"--verbose"}, alone: true,
      files: map[string]string{"main.ts": plain, "broken.ts": broken}, want: map[string]string{"main.ts": settled},
      code: 2, stderr: "broken.ts",
    },
    {
      name: "builtin rules, a write that fails", config: builtin, alone: true,
      files: map[string]string{"main.ts": odd}, code: 3, stderr: "malformed",
    },
    {
      name: "builtin rules, no project", config: builtin, args: []string{"--tsconfig", "missing.json"},
      files: map[string]string{"main.ts": plain}, code: 2, stderr: "missing.json",
    },
    {
      name: "contributed rules", config: contributed,
      files: map[string]string{"main.ts": staged, "dep.ts": dep}, want: map[string]string{"main.ts": final},
    },
    {
      name: "contributed rules beside an imported file of another project", config: contributed, outside: "dep.ts",
      files: map[string]string{"main.ts": staged, "dep.ts": strings.TrimSuffix(dep, ";\n") + "\n"},
      want:  map[string]string{"main.ts": final},
    },
    {
      name: "contributed rules, verbose", config: contributed, args: []string{"--verbose"},
      files: map[string]string{"main.ts": staged, "dep.ts": dep}, want: map[string]string{"main.ts": final},
      stdout: "@ttsc/lint: formatted=2 edits\n",
    },
    {
      name: "contributed rules beside a broken file", config: contributed, args: []string{"--verbose"},
      files: map[string]string{"main.ts": staged, "dep.ts": dep, "broken.ts": broken},
      want:  map[string]string{"main.ts": final}, code: 2, stderr: "broken.ts",
    },
    {
      name: "contributed rules, a write that fails", config: contributed,
      files: map[string]string{"main.ts": odd}, code: 3, stderr: "malformed",
    },
    {
      name: "contributed rules, no project", config: contributed, args: []string{"--tsconfig", "missing.json"},
      files: map[string]string{"main.ts": plain}, code: 2, stderr: "missing.json",
    },
    {
      name: "malformed configuration", config: "rules",
      files: map[string]string{"main.ts": plain}, code: 2, stderr: "lint.config.json",
    },
    {
      name:   "options a rule does not accept",
      config: map[string]any{"rules": map[string]any{"no-var": []any{"error", map[string]any{"typo": true}}}},
      files:  map[string]string{"main.ts": plain}, code: 2, stderr: "no-var",
    },
    {
      name: "malformed flag", config: builtin, args: []string{"--checkers", "many"},
      files: map[string]string{"main.ts": plain}, code: 2, stderr: "checkers",
    },
  } {
    t.Run(c.name, func(t *testing.T) {
      root := t.TempDir()
      names := sortedFileNames(c.files)
      selected := []string{}
      for _, name := range names {
        writeFile(t, filepath.Join(root, name), c.files[name])
        if name != c.outside {
          selected = append(selected, name)
        }
      }
      write := func(name string, value any) {
        text, err := json.Marshal(value)
        if err != nil {
          t.Fatal(err)
        }
        writeFile(t, filepath.Join(root, name), string(text))
      }
      write("tsconfig.json", map[string]any{"compilerOptions": map[string]any{"noLib": true}, "files": selected})
      if c.config != nil {
        write("lint.config.json", c.config)
      }
      var work formatWork
      process := &lintProcess{wrapHost: shareFixtureLibraries, formatWork: &work}

      var stdout, stderr bytes.Buffer
      args := append([]string{"--cwd", root, "--plugins-json", lintManifest(t)}, c.args...)
      code := process.runFormatWithIO(args, &stdout, &stderr)
      if code != c.code || stdout.String() != c.stdout {
        t.Errorf("code=%d stdout=%q, want %d and %q\nstderr %q", code, stdout.String(), c.code, c.stdout, stderr.String())
      }
      if (stderr.Len() != 0) != (c.stderr != "") || !strings.Contains(stderr.String(), c.stderr) {
        t.Errorf("stderr=%q, want %q", stderr.String(), c.stderr)
      }
      if (work.Loaded != 0) != c.alone {
        t.Errorf("work %+v, want the loop without a type graph: %t", work, c.alone)
      }
      for _, name := range names {
        want, changes := c.want[name]
        if !changes {
          want = c.files[name]
        }
        assertFileText(t, filepath.Join(root, name), want)
      }
    })
  }
}

func sortedFileNames(files map[string]string) []string {
  names := map[string]struct{}{}
  for name := range files {
    names[name] = struct{}{}
  }
  return sortedKeys(names)
}
