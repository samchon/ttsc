package linthost

import (
  "strings"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestLintPackagesRunFilesBesideBlockedOnes verifies a waiting or long file
// delays no file that does not need the same checker (#2172, #2176).
//
// Files once waited for their checker while they occupied a worker. Enough
// files of one busy checker then left the other checkers without work, and a
// package started only after the previous package had ended.
//
//  1. Block a syntax rule until a type-aware rule of other files ran.
//  2. Block syntax rules until more of them are active than checkers exist.
//  3. Keep one checker busy while most files need it, until every other file
//     has ended.
//  4. Block a file of one package until a file of the other package ran.
//
// @evidence contracts/testing.md#behavioral-verification Each rule waits for work the scheduler has to run beside it, so a scheduler that serializes the two cannot pass.
// @evidence contracts/testing.md#independent-expectations Channels closed by the awaited rules decide each case; no duration is compared.
// @evidence contracts/testing.md#distinguishing-cases Syntax against typed work, syntax against syntax work, a busy checker against a free one, and two packages cover each dependency the scheduler must not have.
// @evidence contracts/testing.md#execution-ownership Parsed virtual files and zero-value checkers with an explicit worker count need no Program or process; waits end after thirty seconds.
func TestLintPackagesRunFilesBesideBlockedOnes(t *testing.T) {
  lint := func(engine *Engine, files []*shimast.SourceFile, checkers fileCheckers) *packageLint {
    return &packageLint{engine: engine, files: files, checkers: checkers, affected: allFilesAffected(), cycle: &cycleMemo{}}
  }

  t.Run("a syntax rule does not delay typed rules", func(t *testing.T) {
    files := passFiles(t, "typed", 6, "export {};\n")
    var typedFiles sync.WaitGroup
    typedFiles.Add(len(files))
    done := make(chan struct{})
    go func() { typedFiles.Wait(); close(done) }()
    engine := newPassRuleEngine(t,
      &passRule{name: "test/beside-syntax", check: func(ctx *Context, _ *shimast.Node) {
        if ctx.File == files[0] {
          awaitPass(t, done, "a typed rule")
        }
      }},
      &passRule{name: "test/beside-typed", typed: true, check: func(*Context, *shimast.Node) { typedFiles.Done() }},
    )
    lintPackages([]*packageLint{lint(engine, files, newLeasePool(1, files).fileCheckers())}, 2)
  })

  t.Run("more syntax walks than checkers", func(t *testing.T) {
    const walks = 5
    files := passFiles(t, "walk", walks, "export {};\n")
    var active sync.WaitGroup
    active.Add(walks)
    done := make(chan struct{})
    go func() { active.Wait(); close(done) }()
    engine := newPassRuleEngine(t,
      &passRule{name: "test/walks-syntax", check: func(*Context, *shimast.Node) {
        active.Done()
        awaitPass(t, done, "a further syntax walk")
      }},
      &passRule{name: "test/walks-typed", typed: true, check: func(*Context, *shimast.Node) {}},
    )
    lintPackages([]*packageLint{lint(engine, files, newLeasePool(1, files).fileCheckers())}, walks)
  })

  t.Run("a busy checker does not stop the others", func(t *testing.T) {
    files := passFiles(t, "busy", 40, "export {};\n")
    pool := newLeasePool(2, files)
    var others sync.WaitGroup
    for i, file := range files {
      pool.owners[file] = 0
      if i >= 30 {
        pool.owners[file] = 1
        others.Add(1)
      }
    }
    done := make(chan struct{})
    go func() { others.Wait(); close(done) }()
    engine := newPassRuleEngine(t, &passRule{name: "test/busy-typed", typed: true, check: func(ctx *Context, _ *shimast.Node) {
      if pool.owners[ctx.File] == 1 {
        others.Done()
      } else if ctx.File == files[0] {
        awaitPass(t, done, "a file of the free checker")
      }
    }})
    lintPackages([]*packageLint{lint(engine, files, pool.fileCheckers())}, 4)
  })

  t.Run("two packages", func(t *testing.T) {
    first, second := passFiles(t, "first", 1, "export {};\n"), passFiles(t, "second", 1, "export {};\n")
    done := make(chan struct{})
    engine := newPassRuleEngine(t, &passRule{name: "test/packages-syntax", check: func(ctx *Context, _ *shimast.Node) {
      if strings.Contains(string(ctx.File.FileName()), "second") {
        close(done)
      } else {
        awaitPass(t, done, "a file of the second package")
      }
    }})
    lintPackages([]*packageLint{lint(engine, first, fileCheckers{}), lint(engine, second, fileCheckers{})}, 2)
  })
}
