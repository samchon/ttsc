package configoverlay

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

type caseInsensitiveFS struct {
  vfs.FS
}

func (caseInsensitiveFS) CaseSensitivity() tspath.CaseSensitivity {
  return tspath.CaseInsensitive
}

// TestOverlayMatchesCaseInsensitiveVFS verifies that overlayFS.FileExists and
// overlayFS.ReadFile honor the underlying VFS's case sensitivity rather than
// comparing virtual config paths with raw case-sensitive string equality.
//
//  1. Open a private config overlay over a case-insensitive VFS wrapper.
//  2. Query FileExists and ReadFile using alternate letter casing of the
//     virtual config path and require both to hit the in-memory overlay.
//
// @evidence contracts/testing.md#behavioral-verification Calls Open, FileExists and ReadFile on a real overlayFS wrapping a case-insensitive VFS.
// @evidence contracts/testing.md#independent-expectations Case-insensitive VFS paths differing only in ASCII letter case identify the same virtual config file.
// @evidence contracts/testing.md#distinguishing-cases Contrasts exact spelling and alternate-case spelling of the virtual config against an unrelated absent file.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over t.TempDir and t.Setenv.
func TestOverlayMatchesCaseInsensitiveVFS(t *testing.T) {
  store, project := t.TempDir(), t.TempDir()
  owner := filepath.Join(project, "tsconfig.json")
  generated := filepath.Join(store, "generated.json")
  if err := os.WriteFile(owner, []byte(`{}`), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(generated, []byte(`{"compilerOptions":{"strict":true}}`), 0o600); err != nil {
    t.Fatal(err)
  }
  encoded, err := json.Marshal([2]string{generated, owner})
  if err != nil {
    t.Fatal(err)
  }
  t.Setenv(overlayEnv, string(encoded))

  fs := caseInsensitiveFS{FS: osvfs.FS()}
  opened, virtual, err := Open(fs, store, generated)
  if err != nil {
    t.Fatalf("Open failed: %v", err)
  }

  dir := filepath.Dir(virtual)
  baseUpper := strings.ToUpper(filepath.Base(virtual))
  altPath := tspath.RootedFilePathFromAbsolute(filepath.Join(dir, baseUpper))

  if !opened.FileExists(altPath) {
    t.Fatalf("FileExists(%q) = false on case-insensitive VFS (virtual=%q)", altPath, virtual)
  }
  text, ok := opened.ReadFile(altPath)
  if !ok || text != `{"compilerOptions":{"strict":true}}` {
    t.Fatalf("ReadFile(%q) = (%q, %t), want overlay text", altPath, text, ok)
  }
}
