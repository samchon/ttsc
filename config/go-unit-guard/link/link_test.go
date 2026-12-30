package main

import (
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestLinkUnpacksResponseFilesAndSubstitutesImportCfg verifies that the
// `-toolexec` linker wrapper decodes Go's quoted response files and replaces
// only the guarded packages in `importcfg`.
//
//  1. Unpack LF and Windows CRLF response files with quoted paths containing
//     escaped quotes and backslashes, and verify returned arguments, `.rest`
//     content, and single-quote lines without panicking.
//  2. Reject malformed response files and truncated argument lists (`run`)
//     without panicking.
//  3. Substitute guarded entries into an `importcfg` (with and without a
//     trailing newline in the guarded file) and verify replaced packages appear
//     once from the guarded list while unguarded packages remain intact.
func TestLinkUnpacksResponseFilesAndSubstitutesImportCfg(t *testing.T) {
  dir := t.TempDir()

  response := filepath.Join(dir, "args.rsp")
  content := "\"C:\\\\Program Files\\\\guard\\\\importcfg\"\n\"C:\\\\Go\\\\pkg\\\\tool\\\\link.exe\"\n-o\nout.exe\n"
  if err := os.WriteFile(response, []byte(content), 0o600); err != nil {
    t.Fatal(err)
  }
  args, err := unpack(response)
  if err != nil {
    t.Fatalf("unpack failed: %v", err)
  }
  wantArgs := []string{
    `C:\Program Files\guard\importcfg`,
    `C:\Go\pkg\tool\link.exe`,
    "@" + response + rest,
  }
  if !slices.Equal(args, wantArgs) {
    t.Fatalf("unpack args = %q, want %q", args, wantArgs)
  }
  restBytes, err := os.ReadFile(response + rest)
  if err != nil {
    t.Fatal(err)
  }
  if string(restBytes) != "-o\nout.exe\n" {
    t.Fatalf("rest content = %q, want %q", string(restBytes), "-o\nout.exe\n")
  }

  short := filepath.Join(dir, "short.rsp")
  if err := os.WriteFile(short, []byte("only-one-line"), 0o600); err != nil {
    t.Fatal(err)
  }
  if _, err := unpack(short); err == nil || !strings.Contains(err.Error(), "holds no tool and arguments") {
    t.Fatalf("malformed response error = %v, want missing tool/arguments", err)
  }

  guarded := filepath.Join(dir, "guarded.cfg")
  original := filepath.Join(dir, "orig.cfg")
  if err := os.WriteFile(guarded, []byte("packagefile os=/guarded/os.a\npackagefile net=/guarded/net.a\n"), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(original, []byte("packagefile os=/plain/os.a\npackagefile fmt=/plain/fmt.a\npackagefile net=/plain/net.a\n"), 0o600); err != nil {
    t.Fatal(err)
  }
  target, err := substitute(guarded, original)
  if err != nil {
    t.Fatalf("substitute failed: %v", err)
  }
  if target != original+".guarded" {
    t.Fatalf("target = %q, want %q", target, original+".guarded")
  }
  gotBytes, err := os.ReadFile(target)
  if err != nil {
    t.Fatal(err)
  }
  wantCfg := "packagefile os=/guarded/os.a\npackagefile net=/guarded/net.a\npackagefile fmt=/plain/fmt.a\n"
  if string(gotBytes) != wantCfg {
    t.Fatalf("substituted importcfg =\n%s\nwant:\n%s", string(gotBytes), wantCfg)
  }

  crlf := filepath.Join(dir, "crlf.rsp")
  crlfContent := "\"C:\\\\Program Files\\\\guard\\\\importcfg\"\r\n\"C:\\\\Go\\\\pkg\\\\tool\\\\link.exe\"\r\n-o\r\nout.exe\r\n"
  if err := os.WriteFile(crlf, []byte(crlfContent), 0o600); err != nil {
    t.Fatal(err)
  }
  crlfArgs, err := unpack(crlf)
  if err != nil {
    t.Fatalf("unpack CRLF failed: %v", err)
  }
  wantCRLF := []string{
    `C:\Program Files\guard\importcfg`,
    `C:\Go\pkg\tool\link.exe`,
    "@" + crlf + rest,
  }
  if !slices.Equal(crlfArgs, wantCRLF) {
    t.Fatalf("unpack CRLF args = %q, want %q", crlfArgs, wantCRLF)
  }

  singleQuote := filepath.Join(dir, "quote.rsp")
  if err := os.WriteFile(singleQuote, []byte("\"\n\"\nrest\n"), 0o600); err != nil {
    t.Fatal(err)
  }
  if _, err := unpack(singleQuote); err != nil {
    t.Fatalf("unpack single-quote line returned unexpected error: %v", err)
  }

  for _, bad := range [][]string{
    nil,
    {"guarded.cfg"},
    {"guarded.cfg", "link", "-importcfg"},
  } {
    if _, err := run(bad); err == nil {
      t.Fatalf("run(%q) = nil error, want refusal", bad)
    }
  }

  noNewline := filepath.Join(dir, "no-newline.cfg")
  if err := os.WriteFile(noNewline, []byte("packagefile os=/guarded/os.a"), 0o600); err != nil {
    t.Fatal(err)
  }
  noNewlineTarget, err := substitute(noNewline, original)
  if err != nil {
    t.Fatalf("substitute without trailing newline failed: %v", err)
  }
  gotNoNewline, err := os.ReadFile(noNewlineTarget)
  if err != nil {
    t.Fatal(err)
  }
  wantNoNewline := "packagefile os=/guarded/os.a\npackagefile fmt=/plain/fmt.a\npackagefile net=/plain/net.a\n"
  if string(gotNoNewline) != wantNoNewline {
    t.Fatalf("substituted no-newline importcfg =\n%q\nwant:\n%q", string(gotNoNewline), wantNoNewline)
  }
}
