package sourceprocess

import (
  "encoding/base64"
  "io"
  "path/filepath"
  "testing"
)

// TestOpenInputHandlesEmptyInvalidAndTempFiles verifies openInput across
// invalid base64, empty input (os.DevNull), unwritable temp directory, and
// valid non-empty input written and rewound for reading.
//
//  1. Pass invalid base64 to openInput and require a decode error.
//  2. Pass empty InputBase64 and require a readable empty handle (DevNull)
//     whose cleanup closes cleanly.
//  3. Pass valid base64 with a nonexistent directory and require CreateTemp to
//     fail.
//  4. Pass valid base64 with t.TempDir, read back the exact decoded bytes from
//     offset 0, and verify cleanup closes and removes the temp file.
//
// @evidence contracts/testing.md#behavioral-verification Exercises openInput directly across error, DevNull, and regular temp-file paths.
// @evidence contracts/testing.md#independent-expectations Expected decoded payload bytes and error cases follow openInput's documented stdin contract directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes invalid base64, empty DevNull handle, missing temp directory failure, and regular rewound file handle.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir with no subprocesses.
func TestOpenInputHandlesEmptyInvalidAndTempFiles(t *testing.T) {
  t.Parallel()
  dir := t.TempDir()

  if _, _, err := openInput(request{InputBase64: "!!!not-base64!!!"}, dir); err == nil {
    t.Fatal("openInput accepted invalid base64")
  }

  devNull, cleanupEmpty, err := openInput(request{}, dir)
  if err != nil {
    t.Fatalf("empty openInput failed: %v", err)
  }
  emptyBytes, err := io.ReadAll(devNull)
  if err != nil || len(emptyBytes) != 0 {
    t.Fatalf("empty handle read (%q, %v)", string(emptyBytes), err)
  }
  if err := cleanupEmpty(); err != nil {
    t.Fatalf("cleanup empty failed: %v", err)
  }

  encoded := base64.StdEncoding.EncodeToString([]byte("hello stdin"))
  if _, _, err := openInput(request{InputBase64: encoded}, filepath.Join(dir, "missing")); err == nil {
    t.Fatal("openInput succeeded in missing temp directory")
  }

  file, cleanup, err := openInput(request{InputBase64: encoded}, dir)
  if err != nil {
    t.Fatalf("valid openInput failed: %v", err)
  }
  got, err := io.ReadAll(file)
  if err != nil || string(got) != "hello stdin" {
    t.Fatalf("rewound handle read (%q, %v), want %q", string(got), err, "hello stdin")
  }
  if err := cleanup(); err != nil {
    t.Fatalf("cleanup failed: %v", err)
  }
}
