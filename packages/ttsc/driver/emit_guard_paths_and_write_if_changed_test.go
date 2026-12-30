package driver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestEmitGuardPathsAndWriteIfChanged verifies nil-Program and unknown-source
// emit guards, NoEmit plugin emit delegation, writePluginEmitOutput empty-path
// and default-writer handling, and unchangedRegularOutput rejection cases.
//
//  1. Call EmitAllRaw, EmitIncremental, EmitFile, and
//     EmitWithPluginTransformers on a nil Program and require "nil program".
//  2. Load a NoEmit in-memory Program and exercise EmitWithPluginTransformers
//     (NoEmit branch), EmitFile with an unknown SourceFile (error), and
//     writePluginEmitOutput with an empty filename and with a nil writer to a
//     temp file.
//  3. Exercise unchangedRegularOutput and matchesOpenRegularOutput against a
//     missing file, a directory, differing content, matching content, and a
//     closed file descriptor.
//
// @evidence contracts/testing.md#behavioral-verification Runs real emit guards, writePluginEmitOutput, and unchangedRegularOutput over a memoryFS Program and t.TempDir files.
// @evidence contracts/testing.md#independent-expectations Expected guard errors, written file text, and unchangedRegularOutput booleans follow each operation's contract directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes nil Program, unknown target source, NoEmit plugin emit, empty output path, missing/directory/changed/matching files, and closed descriptor.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using memoryFS and t.TempDir with no subprocesses.
func TestEmitGuardPathsAndWriteIfChanged(t *testing.T) {
  t.Parallel()
  var nilProg *Program
  if _, _, err := nilProg.EmitAllRaw(nil); err == nil || !strings.Contains(err.Error(), "nil program") {
    t.Errorf("nil EmitAllRaw err = %v", err)
  }
  if _, _, _, err := nilProg.EmitIncremental(nil, nil); err == nil || !strings.Contains(err.Error(), "nil program") {
    t.Errorf("nil EmitIncremental err = %v", err)
  }
  if _, _, err := nilProg.EmitFile(nil, nil, nil); err == nil || !strings.Contains(err.Error(), "nil program") {
    t.Errorf("nil EmitFile err = %v", err)
  }
  if _, err := nilProg.EmitWithPluginTransformers(nil, nil); err == nil || !strings.Contains(err.Error(), "nil program") {
    t.Errorf("nil EmitWithPluginTransformers err = %v", err)
  }

  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/index.ts", "export const v = 1;\n")
  session := newIncrementalSession(t, root)
  defer session.Close()
  prog := session.Program()

  // NoEmit branch of EmitWithPluginTransformers.
  if _, err := prog.EmitWithPluginTransformers(nil, func(shimtspath.RootedFilePath, string, *shimcompiler.WriteFileData) error {
    return nil
  }); err != nil {
    t.Fatalf("NoEmit EmitWithPluginTransformers failed: %v", err)
  }

  // EmitFile with an unknown SourceFile returns an error.
  foreign := shimparser.ParseSourceFile(shimast.SourceFileParseOptions{
    FileName: shimtspath.RootedFilePathFromAbsolute("/outside/unknown.ts"),
    PathKey:  shimtspath.PathKey("/outside/unknown.ts"),
  }, "export const x = 1;\n", shimcore.ScriptKindTS)
  if _, _, err := prog.EmitFile(nil, foreign, nil); err == nil || !strings.Contains(err.Error(), "unknown emit source") {
    t.Fatalf("unknown EmitFile err = %v", err)
  }

  // writePluginEmitOutput empty filename is a no-op; nil writer uses DefaultWriteFile.
  if err := prog.writePluginEmitOutput("", "ignored", nil, nil); err != nil {
    t.Fatalf("empty writePluginEmitOutput failed: %v", err)
  }
  dir := t.TempDir()
  outPath := filepath.Join(dir, "out.js")
  if err := prog.writePluginEmitOutput(shimtspath.RootedFilePathFromAbsolute(outPath), "export const ok = 1;\n", nil, nil); err != nil {
    t.Fatalf("default-writer writePluginEmitOutput failed: %v", err)
  }
  if raw, err := os.ReadFile(outPath); err != nil || string(raw) != "export const ok = 1;\n" {
    t.Fatalf("default-writer output mismatch: %q %v", string(raw), err)
  }

  // unchangedRegularOutput & matchesOpenRegularOutput branches.
  if unchangedRegularOutput(filepath.Join(dir, "absent.js"), "x") {
    t.Error("absent file reported unchanged")
  }
  if unchangedRegularOutput(dir, "") {
    t.Error("directory reported unchanged")
  }
  if !unchangedRegularOutput(outPath, "export const ok = 1;\n") {
    t.Error("identical regular file reported changed")
  }
  if unchangedRegularOutput(outPath, "export const ok = 2;\n") {
    t.Error("same-size modified content reported unchanged")
  }
  // Closed descriptor fails Stat inside matchesOpenRegularOutput.
  info, err := os.Lstat(outPath)
  if err != nil {
    t.Fatal(err)
  }
  f, err := os.OpenFile(outPath, os.O_RDWR, 0)
  if err != nil {
    t.Fatal(err)
  }
  _ = f.Close()
  if matchesOpenRegularOutput(f, outPath, info, "export const ok = 1;\n") {
    t.Error("closed file descriptor reported matching")
  }
}
