package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "path/filepath"
  "runtime"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// @evidence contracts/testing.md#behavioral-verification A probe through a lexical directory alias joins the physical read of the selected file so the proof reports the physical path.
// @evidence contracts/testing.md#independent-expectations The expected physical path and bytes come from the test's own directory layout and literal file contents.
// @evidence contracts/testing.md#distinguishing-cases The alias spelling and the physical spelling differ, so a proof keyed on the lexical path alone fails.
// @evidence contracts/testing.md#execution-ownership This Go unit owns a native directory-link fixture and calls the actual observation/proof adapter. Windows junction creation uses the existing windowsjunction helper's owned cmd child and opt-in trace; it does not launch Node or a product host. POSIX permission-denied symlink setup is explicitly skipped, while other setup failures fail; no successful alias coverage is certified on a skipped host.
func TestInputObservationFSJoinsSelectedAliasProbeToPhysicalRead(t *testing.T) {
  root := t.TempDir()
  target := filepath.Join(root, "target")
  if err := os.Mkdir(target, 0o755); err != nil {
    t.Fatal(err)
  }
  physical := filepath.Join(target, "value.js")
  contents := "export const value = true;\n"
  if err := os.WriteFile(physical, []byte(contents), 0o644); err != nil {
    t.Fatal(err)
  }
  alias := filepath.Join(root, "alias")
  if runtime.GOOS == "windows" {
    if err := windowsjunction.Create(alias, target); err != nil {
      t.Fatalf("create owned directory junction: %v", err)
    }
  } else if err := os.Symlink(target, alias); err != nil {
    if errors.Is(err, os.ErrPermission) {
      t.Skipf("host denied permission for the owned directory symlink fixture: %v", err)
    }
    t.Fatalf("create owned directory symlink: %v", err)
  }
  lexical := filepath.Join(alias, "value.js")
  observed := newInputObservationFS(DefaultFS())
  if !observed.FileExists(shimtspath.RootedFilePathFromAbsolute(lexical)) {
    t.Fatal("selected lexical alias was not found")
  }
  if _, ok := observed.ReadFile(shimtspath.RootedFilePathFromAbsolute(physical)); !ok {
    t.Fatal("selected physical source was not read")
  }

  digest := sha256.Sum256([]byte(contents))
  hash, realpath, failure := observed.proof(lexical)
  if failure != "" || hash == nil || *hash != hex.EncodeToString(digest[:]) {
    t.Fatalf("alias proof hash = %v, failure %q", hash, failure)
  }
  if realpath == nil {
    t.Fatalf("alias proof realpath = nil, want %q", physical)
  }
  actualInfo, err := os.Stat(*realpath)
  if err != nil {
    t.Fatal(err)
  }
  expectedInfo, err := os.Stat(physical)
  if err != nil {
    t.Fatal(err)
  }
  if !os.SameFile(actualInfo, expectedInfo) {
    t.Fatalf("alias proof realpath = %q, want %q", *realpath, physical)
  }
}
