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
