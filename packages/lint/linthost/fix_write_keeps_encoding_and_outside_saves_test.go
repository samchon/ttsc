package linthost

import (
  "bytes"
  "os"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestFixWriteKeepsEncodingAndOutsideSaves verifies ttsc fix changes the text
// of a source and nothing else about its file.
//
// The compiler decodes a source before a rule sees it. Writing the edited text
// as plain UTF-8 dropped a byte order mark, turned UTF-16 into UTF-8 and
// replaced whatever was saved after the compiler read the file.
//
//  1. Fix one word in a UTF-8 file with a byte order mark and in UTF-16 files of
//     both byte orders. Require every other byte to stay.
//  2. Save another version of a fourth file while its rule runs. Require the
//     next pass to fix that version.
//  3. Fix a UTF-16 file with an odd last byte. Require the command to fail and
//     the file to keep its bytes.
//
// @evidence contracts/testing.md#behavioral-verification The fix command runs on real files and the raw bytes it leaves are compared.
// @evidence contracts/testing.md#independent-expectations The test spells the bytes of every encoding itself, including one surrogate pair, instead of calling the product encoder.
// @evidence contracts/testing.md#distinguishing-cases Three byte order marks, a save between load and write, and bytes that no text can restore each fail another way when the write ignores the disk.
// @evidence contracts/testing.md#execution-ownership Calls the in-process fix command twice on temporary projects. No product binary is started.
func TestFixWriteKeepsEncodingAndOutsideSaves(t *testing.T) {
  runAlone(t)
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  const (
    rewrite = "source-write/rewrite"
    outside = "export const saved = \"NEED\";\n// typed meanwhile\n"
  )
  root := t.TempDir()
  saved := filepath.Join(root, "src", "saved.ts")
  var visits atomic.Int64
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:  rewrite,
    scope: publicrule.FileCacheAST,
    check: func(ctx *publicrule.Context) {
      if strings.HasSuffix(string(ctx.File.FileName()), "/saved.ts") && visits.Add(1) == 1 {
        if err := os.WriteFile(saved, []byte(outside), 0o644); err != nil {
          t.Error(err)
        }
      }
      if at := strings.Index(ctx.File.Text(), "NEED"); at >= 0 {
        ctx.ReportRangeFix(at, at+4, "rewrite", publicrule.TextEdit{Pos: at, End: at + 4, Text: "DONE"})
      }
    },
  })

  // The comment holds U+1F600, which UTF-16 stores as the units D83D DE00.
  utf8 := func(word string) []byte {
    return []byte("\xEF\xBB\xBFexport const text = \"" + word + "\"; // \xF0\x9F\x98\x80\n")
  }
  utf16 := func(word string, little bool) []byte {
    unit := func(high, low byte) []byte {
      if little {
        return []byte{low, high}
      }
      return []byte{high, low}
    }
    out := unit(0xFE, 0xFF)
    for _, char := range []byte("export const text = \"" + word + "\"; // ") {
      out = append(out, unit(0, char)...)
    }
    out = append(out, unit(0xD8, 0x3D)...)
    out = append(out, unit(0xDE, 0x00)...)
    return append(out, unit(0, '\n')...)
  }
  want := map[string][]byte{}
  write := func(directory, name string, body []byte) {
    t.Helper()
    writeFile(t, filepath.Join(directory, "src", name), string(body))
  }
  configure := func(directory string) {
    t.Helper()
    writeFile(t, filepath.Join(directory, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"target":"ES2022","lib":["ES5"],"module":"ESNext","moduleResolution":"Bundler","types":[]},"include":["src"]}`)
    seedLintRules(t, directory, map[string]string{rewrite: "error"})
  }
  fix := func(directory string) (int, string) {
    t.Helper()
    code, _, stderr := runCommand(t, []string{"fix", "--cwd", directory, "--plugins-json", lintManifest(t)})
    return code, stderr
  }

  configure(root)
  write(root, "marked.ts", utf8("NEED"))
  write(root, "little.ts", utf16("NEED", true))
  write(root, "big.ts", utf16("NEED", false))
  write(root, "saved.ts", []byte("export const saved = \"NEED\";\n"))
  want["marked.ts"] = utf8("DONE")
  want["little.ts"] = utf16("DONE", true)
  want["big.ts"] = utf16("DONE", false)
  want["saved.ts"] = []byte(strings.Replace(outside, "NEED", "DONE", 1))
  if code, stderr := fix(root); code != 0 {
    t.Fatalf("fix code=%d stderr=%q", code, stderr)
  }
  for name, body := range want {
    got, err := os.ReadFile(filepath.Join(root, "src", name))
    if err != nil {
      t.Fatal(err)
    }
    if !bytes.Equal(got, body) {
      t.Errorf("%s bytes = %q, want %q", name, got, body)
    }
  }

  broken := t.TempDir()
  odd := append(utf16("NEED", true), 0x20)
  configure(broken)
  write(broken, "odd.ts", odd)
  if code, stderr := fix(broken); code != 3 || !strings.Contains(stderr, "malformed") {
    t.Fatalf("malformed UTF-16: code=%d stderr=%q, want 3 and its reason", code, stderr)
  }
  assertFileText(t, filepath.Join(broken, "src", "odd.ts"), string(odd))
}
