package main

import (
  "bytes"
  "encoding/json"
  "errors"
  "slices"
  "testing"
)

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) {
  return 0, errors.New("write failed")
}

// TestWriteOptions verifies compiler option JSON generation, list element
// metadata, Unicode ASCII fold emission, whitespace enumeration and writer
// error propagation.
//
// @evidence contracts/testing.md#behavioral-verification Invokes writeOptions directly against an in-memory bytes.Buffer and a failing io.Writer and parses the emitted JSON payload.
// @evidence contracts/testing.md#independent-expectations Independently asserts known TypeScript options (`strict`, `rootDirs`), Kelvin sign Unicode fold (`\u212a` -> `k`), ASCII/NBSP whitespace entries and error propagation.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes boolean options from list file-path options with element kinds, and successful encoding from writer failure.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using in-memory writers; touches no filesystem or external process.
func TestWriteOptions(t *testing.T) {
  var buf bytes.Buffer
  if err := writeOptions(&buf); err != nil {
    t.Fatalf("writeOptions failed: %v", err)
  }
  var decoded struct {
    Options        []option          `json:"options"`
    AsciiFolds     map[string]string `json:"asciiFolds"`
    EnumWhitespace []string          `json:"enumWhitespace"`
  }
  if err := json.Unmarshal(buf.Bytes(), &decoded); err != nil {
    t.Fatalf("json.Unmarshal failed: %v", err)
  }
  if len(decoded.Options) == 0 {
    t.Fatal("expected non-empty compiler options")
  }
  var sawStrict, sawRootDirs bool
  for _, opt := range decoded.Options {
    if opt.Name == "strict" && opt.Kind == "boolean" {
      sawStrict = true
    }
    if opt.Name == "rootDirs" && opt.Kind == "list" && opt.Element != "" && opt.FilePath {
      sawRootDirs = true
    }
  }
  if !sawStrict {
    t.Fatal("expected boolean option strict")
  }
  if !sawRootDirs {
    t.Fatal("expected list filePath option rootDirs with element kind")
  }
  if decoded.AsciiFolds["\u212a"] != "k" {
    t.Fatalf("expected Kelvin sign fold to k, got %q", decoded.AsciiFolds["\u212a"])
  }
  if !slices.Contains(decoded.EnumWhitespace, " ") || !slices.Contains(decoded.EnumWhitespace, "\u00a0") {
    t.Fatal("expected ASCII and NBSP entries in enumWhitespace")
  }
  if err := writeOptions(failingWriter{}); err == nil {
    t.Fatal("expected error when writer fails")
  }
}
