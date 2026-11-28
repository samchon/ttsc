package configloaderscratch

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"
)

// TestCreateLoaderTempDirAdvancesPastARefusingBase verifies that the shared
// config loader allocator keeps a qualified system temporary directory first
// and treats a base that refuses the directory as unavailable.
//
// The loaders advanced only past a refused identity directory, so a qualified
// but read-only TEMP failed the config load although a later base could hold
// the loader.
//
//  1. Create the loader below a qualified TEMP on the config's volume.
//  2. On POSIX, make that TEMP read-only and observe the loader below a later
//     base instead of an error.
//
// @evidence contracts/testing.md#behavioral-verification Calls CreateLoaderTempDir on an authored project and TEMP and asserts the created directory's parent.
// @evidence contracts/testing.md#independent-expectations The authored TEMP defines the first expected parent, and its mode bits define the refusal.
// @evidence contracts/testing.md#distinguishing-cases A writable qualified TEMP is used, while the same TEMP made read-only is skipped for a later base.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the allocator in-process on its own tree. Windows and a superuser cannot observe a mode-bit refusal, so the second step runs only for an unprivileged POSIX user.
func TestCreateLoaderTempDirAdvancesPastARefusingBase(t *testing.T) {
  root, err := canonicalDirectory(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  project := filepath.Join(root, "project")
  temp := filepath.Join(root, "temp")
  for _, directory := range []string{filepath.Join(project, "node_modules"), temp} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  config := filepath.Join(project, "banner.config.ts")
  created, err := CreateLoaderTempDir(config, temp, "", "ttsc-config-loader-")
  if err != nil {
    t.Fatal(err)
  }
  if filepath.Dir(created) != temp {
    t.Fatalf("qualified TEMP placed the loader at %q, want below %q", created, temp)
  }
  if err := os.RemoveAll(created); err != nil {
    t.Fatal(err)
  }

  if runtime.GOOS == "windows" || os.Geteuid() == 0 {
    return
  }
  if err := os.Chmod(temp, 0o500); err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() { _ = os.Chmod(temp, 0o755) })
  created, err = CreateLoaderTempDir(config, temp, "", "ttsc-config-loader-")
  if err != nil {
    t.Fatalf("a read-only TEMP failed the loader: %v", err)
  }
  t.Cleanup(func() { _ = os.RemoveAll(created) })
  if filepath.Dir(created) == temp {
    t.Fatalf("read-only TEMP still received the loader: %q", created)
  }
}
