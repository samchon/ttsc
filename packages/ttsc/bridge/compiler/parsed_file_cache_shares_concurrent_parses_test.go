package compiler

import (
  "runtime"
  "sync/atomic"
  "testing"
  "testing/synctest"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
)

type parseInput struct {
  vfs.FS
  text  string
  reads atomic.Int32
}

func (d *parseInput) ReadFile(tspath.RootedFilePath) (string, bool) {
  d.reads.Add(1)
  return d.text, true
}

type pausedParser struct {
  CompilerHost
  disk    parseInput
  release chan struct{}
  parses  atomic.Int32
  fail    bool
}

func (p *pausedParser) FS() vfs.FS { return &p.disk }

func (p *pausedParser) GetSourceFile(opts ast.SourceFileParseOptions) *ast.SourceFile {
  text, _ := p.disk.ReadFile(opts.FileName)
  return p.parse(opts, text)
}

func (p *pausedParser) parse(opts ast.SourceFileParseOptions, text string) *ast.SourceFile {
  p.parses.Add(1)
  if p.release != nil {
    <-p.release
  }
  if p.fail {
    panic("interrupted parse")
  }
  return parser.ParseSourceFile(opts, text, core.ScriptKindTS)
}

// TestParsedFileCacheSharesConcurrentParses verifies that one parse serves
// overlapping requests for the same version (samchon/ttsc#3157).
//
//  1. Block eight requests on a cold file, then on a changed file.
//  2. Request a different text at that path and a source at another path.
//  3. Require independent progress, one tree per text and one read per request.
//  4. Interrupt a parser and require a waiting host to finish the same source.
//
// @evidence contracts/testing.md#behavioral-verification ShareParsedFiles wraps parsers counting both reads and actual parses while callers overlap.
// @evidence contracts/testing.md#independent-expectations Eight requests observe identical bytes. An independent source and a different version each require their own parse.
// @evidence contracts/testing.md#distinguishing-cases Cold and stale entries both race. A global parse lock blocks the independent file and a path-only answer mixes versions.
// @evidence contracts/testing.md#execution-ownership Channels and synctest control the in-memory parsers without a process or clock.
func TestParsedFileCacheSharesConcurrentParses(t *testing.T) {
  for _, name := range []string{"cold", "warm"} {
    verify := func(t *testing.T) {
      warm := name == "warm"
      cache := NewParsedFileCache()
      options := func(name string) ast.SourceFileParseOptions {
        path := tspath.RootedFilePathFromAbsolute("/project/" + name)
        return ast.SourceFileParseOptions{FileName: path, PathKey: tspath.CaseSensitive.PathKey(path.AsPath())}
      }
      opts := options("a.ts")
      var original *ast.SourceFile
      if warm {
        seed := &pausedParser{disk: parseInput{text: "export const a = 0;"}}
        original = ShareParsedFiles(cache, seed).GetSourceFile(opts)
      }
      const count = 8
      first := &pausedParser{disk: parseInput{text: "export const a = 1;"}, release: make(chan struct{})}
      answers := make(chan *ast.SourceFile, count)
      for range count {
        go func() { answers <- ShareParsedFiles(cache, first).GetSourceFile(opts) }()
      }
      synctest.Wait()
      active := first.parses.Load()
      second := &pausedParser{disk: parseInput{text: "export const a = 2;"}}
      independent := &pausedParser{disk: parseInput{text: "export const b = 3;"}}
      changed := make(chan *ast.SourceFile, 1)
      other := make(chan *ast.SourceFile, 1)
      go func() { changed <- ShareParsedFiles(cache, second).GetSourceFile(opts) }()
      go func() { other <- ShareParsedFiles(cache, independent).GetSourceFile(options("b.ts")) }()
      synctest.Wait()
      if len(other) != 1 {
        t.Error("blocked an independent parse")
      }
      close(first.release)
      tree := <-answers
      for range count - 1 {
        if file := <-answers; file != tree {
          t.Error("identical concurrent reads returned different trees")
        }
      }
      if active != 1 || first.parses.Load() != 1 || first.disk.reads.Load() != count {
        t.Errorf("warm=%v active parses=%d completed=%d reads=%d", warm, active, first.parses.Load(), first.disk.reads.Load())
      }
      for host, file := range map[*pausedParser]*ast.SourceFile{first: tree, second: <-changed, independent: <-other} {
        if file == nil || file.Text() != host.disk.text || host.parses.Load() != 1 {
          t.Errorf("wrong tree or parse count for %q", host.disk.text)
        }
      }
      runtime.KeepAlive(original)
    }
    // A failing bubble calls FailNow. Keep each schedule independent.
    t.Run(name, func(t *testing.T) { synctest.Test(t, verify) })
  }
  interrupt := func(t *testing.T) {
    cache := NewParsedFileCache()
    opts := ast.SourceFileParseOptions{FileName: tspath.RootedFilePathFromAbsolute("/a.ts"), PathKey: "/a.ts"}
    const text = "export const a = 1;"
    failed := &pausedParser{disk: parseInput{text: text}, release: make(chan struct{}), fail: true}
    recovered := make(chan any, 1)
    go func() {
      defer func() { recovered <- recover() }()
      ShareParsedFiles(cache, failed).GetSourceFile(opts)
    }()
    synctest.Wait()
    retry := &pausedParser{disk: parseInput{text: text}}
    answer := make(chan *ast.SourceFile, 1)
    go func() { answer <- ShareParsedFiles(cache, retry).GetSourceFile(opts) }()
    synctest.Wait()
    close(failed.release)
    if fault := <-recovered; fault != "interrupted parse" {
      t.Errorf("unexpected parser failure %v", fault)
    }
    if file := <-answer; file == nil || file.Text() != text || retry.parses.Load() != 1 {
      t.Error("failed parser prevented retry")
    }
  }
  t.Run("interrupted", func(t *testing.T) { synctest.Test(t, interrupt) })
}
