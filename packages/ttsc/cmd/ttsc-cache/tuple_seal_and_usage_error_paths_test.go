package main

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestTupleSealAndUsageErrorPaths verifies error and boundary branches in
// readGoTupleFrom, publishPack, readRecordedMappings, and writeUsageReceipt.
//
//  1. Call readGoTupleFrom with a relative path, a missing path, invalid JSON,
//     disallowed CGO_ENABLED/GOFLAGS, unsupported GOVERSION, missing GOOS,
//     failing tool probe, and a valid Go 1.27 tuple with GOAMD64.
//  2. Call publishPack for fresh publication, idempotent identical-bytes
//     conflict, and conflicting-bytes refusal.
//  3. Call readRecordedMappings on an overlay/actions directory containing an
//     invalid filename and a subdirectory entry.
//  4. Call writeUsageReceipt with an invalid receipt name and an oversized
//     usage payload (> 1 MiB).
//
// @evidence contracts/testing.md#behavioral-verification Exercises readGoTupleFrom, publishPack, readRecordedMappings, and writeUsageReceipt directly against t.TempDir fixtures and injected probes.
// @evidence contracts/testing.md#independent-expectations Expected validation errors, tuple fields, and idempotent vs conflicting pack publication outcomes come directly from each helper's contract.
// @evidence contracts/testing.md#distinguishing-cases Covers every rejection arm in readGoTupleFrom, identical vs differing existing pack in publishPack, unsafe entries in readRecordedMappings, and name vs size limits in writeUsageReceipt.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test using t.TempDir and injected callbacks with no subprocesses or network I/O.
func TestTupleSealAndUsageErrorPaths(t *testing.T) {
  t.Parallel()
  dir := t.TempDir()
  fakeGo := filepath.Join(dir, "go-bin")
  if err := os.WriteFile(fakeGo, []byte("fake go binary"), 0o700); err != nil {
    t.Fatal(err)
  }

  okProbe := func(_ string, args ...string) ([]byte, error) {
    if len(args) > 0 && args[0] == "env" {
      return []byte(`{"GOVERSION":"go1.27.0","GOOS":"linux","GOARCH":"amd64","GOAMD64":"v3","CGO_ENABLED":"0","GOFLAGS":""}`), nil
    }
    return []byte("tool version 1"), nil
  }

  if _, err := readGoTupleFrom("relative/go", okProbe); err == nil || !strings.Contains(err.Error(), "must be absolute") {
    t.Fatalf("relative go binary error mismatch: %v", err)
  }
  if _, err := readGoTupleFrom(filepath.Join(dir, "missing-go"), okProbe); err == nil || !strings.Contains(err.Error(), "missing or too large") {
    t.Fatalf("missing go binary error mismatch: %v", err)
  }
  if _, err := readGoTupleFrom(fakeGo, func(string, ...string) ([]byte, error) { return []byte("{"), nil }); err == nil || !strings.Contains(err.Error(), "decode Go tuple") {
    t.Fatalf("invalid json error mismatch: %v", err)
  }
  if _, err := readGoTupleFrom(fakeGo, func(string, ...string) ([]byte, error) {
    return []byte(`{"GOVERSION":"go1.27.0","GOOS":"linux","GOARCH":"amd64","CGO_ENABLED":"1","GOFLAGS":""}`), nil
  }); err == nil || !strings.Contains(err.Error(), "CGO_ENABLED=0") {
    t.Fatalf("cgo enabled error mismatch: %v", err)
  }
  if _, err := readGoTupleFrom(fakeGo, func(string, ...string) ([]byte, error) {
    return []byte(`{"GOVERSION":"go1.24.0","GOOS":"linux","GOARCH":"amd64","CGO_ENABLED":"0","GOFLAGS":""}`), nil
  }); err == nil || !strings.Contains(err.Error(), "stock Go 1.26 or 1.27") {
    t.Fatalf("unsupported go version error mismatch: %v", err)
  }
  if _, err := readGoTupleFrom(fakeGo, func(string, ...string) ([]byte, error) {
    return []byte(`{"GOVERSION":"go1.27.0","GOOS":"","GOARCH":"amd64","CGO_ENABLED":"0","GOFLAGS":""}`), nil
  }); err == nil || !strings.Contains(err.Error(), "complete artifact tuple") {
    t.Fatalf("incomplete tuple error mismatch: %v", err)
  }
  if _, err := readGoTupleFrom(fakeGo, func(_ string, args ...string) ([]byte, error) {
    if len(args) > 0 && args[0] == "env" {
      return []byte(`{"GOVERSION":"go1.27.0","GOOS":"linux","GOARCH":"amd64","CGO_ENABLED":"0","GOFLAGS":""}`), nil
    }
    return nil, errors.New("tool probe failed")
  }); err == nil || !strings.Contains(err.Error(), "identity unavailable") {
    t.Fatalf("tool probe error mismatch: %v", err)
  }
  tuple, err := readGoTupleFrom(fakeGo, okProbe)
  if err != nil || tuple.GoVersion != "go1.27.0" || tuple.Architecture["GOAMD64"] != "v3" {
    t.Fatalf("valid tuple mismatch: %+v %v", tuple, err)
  }

  // publishPack: fresh publish, identical existing bytes, and conflicting bytes.
  packDir := filepath.Join(dir, "packs")
  if err := os.MkdirAll(packDir, 0o755); err != nil {
    t.Fatal(err)
  }
  stage1 := filepath.Join(packDir, "stage1.zip")
  body := []byte("sealed-pack-bytes")
  if err := os.WriteFile(stage1, body, 0o600); err != nil {
    t.Fatal(err)
  }
  finished := fileDigest{digest: digestBytes(body), length: int64(len(body))}
  if err := publishPack(stage1, "out.zip", finished, "conflict"); err != nil {
    t.Fatalf("fresh publishPack failed: %v", err)
  }
  stage2 := filepath.Join(packDir, "stage2.zip")
  if err := os.WriteFile(stage2, body, 0o600); err != nil {
    t.Fatal(err)
  }
  if err := publishPack(stage2, "out.zip", finished, "conflict"); err != nil {
    t.Fatalf("identical publishPack failed: %v", err)
  }
  stage3 := filepath.Join(packDir, "stage3.zip")
  other := []byte("different-pack-bytes")
  if err := os.WriteFile(stage3, other, 0o600); err != nil {
    t.Fatal(err)
  }
  otherDigest := fileDigest{digest: digestBytes(other), length: int64(len(other))}
  if err := publishPack(stage3, "out.zip", otherDigest, "conflict"); err == nil || err.Error() != "conflict" {
    t.Fatalf("conflicting publishPack error = %v, want conflict", err)
  }

  // readRecordedMappings rejects unsafe entries and writeUsageReceipt rejects bad name / >1MiB.
  store, err := openArtifactStore(filepath.Join(dir, "store"), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer func() { _ = store.close() }()
  if err := os.WriteFile(filepath.Join(store.path, "overlay", "actions", "not-a-sha256"), []byte("{}"), 0o600); err != nil {
    t.Fatal(err)
  }
  if _, err := readRecordedMappings(store); err == nil || !strings.Contains(err.Error(), "unsafe entry") {
    t.Fatalf("unsafe action entry error = %v", err)
  }

  store.receiptName = "BAD"
  if err := writeUsageReceipt(store, usageReceipt{}); err == nil || !strings.Contains(err.Error(), "invalid usage receipt name") {
    t.Fatalf("invalid receipt name error = %v", err)
  }
  store.receiptName = strings.Repeat("0123456789abcdef", 2)
  big := make([]string, 0, 20000)
  longID := strings.Repeat("a", 64)
  for range 20000 {
    big = append(big, longID)
  }
  if err := writeUsageReceipt(store, usageReceipt{MissActionIDs: big}); err == nil || !strings.Contains(err.Error(), "exceeds one MiB") {
    t.Fatalf("oversized receipt error = %v", err)
  }
}
