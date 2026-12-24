package evidence

import (
  "os"
  "path/filepath"
  "testing"
)

// writeLinkedDocuments builds a real directory and a link that names it, or
// fails when the platform refuses to create either.
//
// The shared linkDirectory helper creates a symbolic link on POSIX and a directory junction on Windows.
func writeLinkedDocuments(t *testing.T, workspace string, files map[string]string) {
  t.Helper()
  target := filepath.Join(workspace, "target")
  for relative, content := range files {
    absolute := filepath.Join(target, filepath.FromSlash(relative))
    if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(absolute, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  if err := linkDirectory(t, target, filepath.Join(workspace, "documents")); err != nil {
    t.Fatalf("this platform refused to create a link: %v", err)
  }
}
