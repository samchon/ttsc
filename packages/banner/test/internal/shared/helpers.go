package shared

import (
  "os"
  "path/filepath"
  "testing"
)

// WriteFile writes a fixture file, creating parent directories first.
func WriteFile(t *testing.T, file string, contents string) {
  t.Helper()
  if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(file, []byte(contents), 0o644); err != nil {
    t.Fatal(err)
  }
}
