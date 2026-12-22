package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// assertFormatUnchanged seeds a project with `src`, runs `ttsc format` with a
// default `format: {}` block, and asserts the file on disk is byte-identical
// to `src`. Used for canonical indentation and source-preservation boundaries
// such as comment-bearing syntax the formatter must leave intact. The caller
// owns the unchanged-output premise; this helper does not establish that every
// source matches Prettier's complete output.
func assertFormatUnchanged(t *testing.T, src string) {
  t.Helper()
  assertFormatResult(t, src, src)
}

// assertFormatResult seeds a project with `src`, runs `ttsc format` with a
// default `format: {}` block, and asserts the file on disk equals `want`. Use
// for active transformations with a caller-authored expected output, while
// assertFormatUnchanged covers cases whose output must equal their input.
func assertFormatResult(t *testing.T, src, want string) {
  t.Helper()
  assertFormatResultWithFormat(t, src, want, map[string]any{})
}

// assertFormatUnchangedWithFormat is assertFormatUnchanged with a non-default
// format block (e.g. a different tabWidth or printWidth).
func assertFormatUnchangedWithFormat(t *testing.T, src string, format map[string]any) {
  t.Helper()
  assertFormatResultWithFormat(t, src, src, format)
}

// assertFormatResultWithFormat is assertFormatResult parameterized on the
// `format` block contents.
func assertFormatResultWithFormat(t *testing.T, src, want string, format map[string]any) {
  t.Helper()
  root := seedLintProject(t, src)
  seedLintConfig(t, root, map[string]any{"format": format})
  code, stdout, stderr := runCommand(t, []string{
    "format", "--cwd", root, "--plugins-json", lintManifest(t),
  })
  if code != 0 {
    t.Fatalf("format failed: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  got, err := os.ReadFile(filepath.Join(root, "src", "main.ts"))
  if err != nil {
    t.Fatalf("ReadFile: %v", err)
  }
  if string(got) != want {
    t.Fatalf("format result mismatch:\nwant %q\ngot  %q", want, string(got))
  }
}

// formatCase is one source file of a project that several cases share.
type formatCase struct {
  // name labels the subtest and names the file.
  name string
  // ext is the source extension, ".ts" when empty.
  ext string
  src string
  // want is the formatted text. Empty means the source stays as written.
  want string
}

// assertFormatCases formats every case as its own file of one project and
// compares each file with its expectation.
//
// The built-in format rules decide one file from that file's syntax and text,
// so cases cannot reach each other and one command run answers all of them. A
// case that needs another configuration, exit code or cross-file rule belongs
// in a run of its own.
func assertFormatCases(t *testing.T, format map[string]any, cases []formatCase) {
  t.Helper()
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "target": "ES2022", "module": "commonjs", "allowJs": true, "jsx": "preserve", "noEmit": true },
  "include": ["src"]
}
`)
  seedLintConfig(t, root, map[string]any{"format": format})
  files := make([]string, len(cases))
  taken := make(map[string]struct{}, len(cases))
  for i, c := range cases {
    ext := c.ext
    if ext == "" {
      ext = ".ts"
    }
    name := strings.ReplaceAll(c.name, " ", "-") + ext
    if _, ok := taken[name]; ok {
      t.Fatalf("two format cases share the file %s", name)
    }
    taken[name] = struct{}{}
    files[i] = filepath.Join(root, "src", name)
    writeFile(t, files[i], c.src)
  }
  code, stdout, stderr := runCommand(t, []string{
    "format", "--cwd", root, "--plugins-json", lintManifest(t),
  })
  if code != 0 {
    t.Fatalf("format failed: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  for i, c := range cases {
    t.Run(c.name, func(t *testing.T) {
      want := c.want
      if want == "" {
        want = c.src
      }
      assertFileText(t, files[i], want)
    })
  }
}
