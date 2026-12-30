package driver

import (
  "path/filepath"
  "strconv"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestLinkedTransformProjectsDetectsNonAdmittedOverlapAndRelativeUnowned
// verifies that sourceProjects detects overlapping source ownership even when
// an earlier project is non-admitted (falls back to chain 0 or default), and
// that validateCoverage rejects non-absolute entries in plan.Unowned.
//
//  1. Build a minimal in-memory Program with one source file.
//  2. Construct a plan where a non-admitted project (admitted[0]=false) and an
//     admitted project (admitted[1]=true) both claim the same source file, and
//     require sourceProjects to report an overlap error naming both tsconfigs.
//  3. Also verify overlap detection when two non-admitted projects claim the
//     same source file (both mapping to fallback chain).
//  4. Pass a relative path in plan.Unowned to validateCoverage and require an
//     error instead of silently resolving it relative to cwd.
//
// @evidence contracts/testing.md#behavioral-verification Exercises sourceProjects and validateCoverage directly on a real loaded in-memory Program.
// @evidence contracts/testing.md#independent-expectations Expected overlap error substrings and relative-path rejection come directly from the plan validation contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes non-admitted+admitted overlap (where owners[file] was 0) and non-admitted+non-admitted overlap (where both mapped to fallback) from valid single-owner plans, plus relative vs absolute Unowned paths.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test over one memoryFS Program with no subprocesses.
func TestLinkedTransformProjectsDetectsNonAdmittedOverlapAndRelativeUnowned(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  srcPath := write("src/shared.ts", "export const shared = 1;\n")

  session := newIncrementalSession(t, root)
  defer session.Close()
  prog := session.Program()

  tsconfigA := filepath.Join(root, "a", "tsconfig.json")
  tsconfigB := filepath.Join(root, "b", "tsconfig.json")

  t.Run("non-admitted then admitted overlap without default", func(t *testing.T) {
    plan := &linkedTransformProjects{
      Projects: []linkedTransformProject{
        {Cwd: filepath.Join(root, "a"), Tsconfig: tsconfigA, Sources: []string{srcPath}},
        {Cwd: filepath.Join(root, "b"), Tsconfig: tsconfigB, Sources: []string{srcPath}},
      },
      admitted: []bool{false, true},
    }
    _, _, err := plan.sourceProjects(prog)
    if err == nil || !strings.Contains(err.Error(), strconv.Quote(tsconfigA)) || !strings.Contains(err.Error(), strconv.Quote(tsconfigB)) {
      t.Fatalf("expected overlap error naming both tsconfigs, got: %v", err)
    }
  })

  t.Run("two non-admitted projects overlapping", func(t *testing.T) {
    def := 2
    plan := &linkedTransformProjects{
      Projects: []linkedTransformProject{
        {Cwd: filepath.Join(root, "a"), Tsconfig: tsconfigA, Sources: []string{srcPath}},
        {Cwd: filepath.Join(root, "b"), Tsconfig: tsconfigB, Sources: []string{srcPath}},
        {Cwd: root, Tsconfig: filepath.Join(root, "tsconfig.json")},
      },
      Default:  &def,
      admitted: []bool{false, false, true},
    }
    _, _, err := plan.sourceProjects(prog)
    if err == nil || !strings.Contains(err.Error(), strconv.Quote(tsconfigA)) || !strings.Contains(err.Error(), strconv.Quote(tsconfigB)) {
      t.Fatalf("expected overlap error between two non-admitted projects, got: %v", err)
    }
  })

  t.Run("validateCoverage rejects relative Unowned path", func(t *testing.T) {
    def := 0
    plan := &linkedTransformProjects{
      Projects: []linkedTransformProject{
        {Cwd: root, Tsconfig: filepath.Join(root, "tsconfig.json")},
      },
      Default:  &def,
      Unowned:  []string{"src/shared.ts"},
      admitted: []bool{true},
    }
    err := plan.validateCoverage(prog, map[*shimast.SourceFile]int{}, []*shimast.SourceFile{prog.SourceFile(srcPath)})
    if err == nil || !strings.Contains(err.Error(), "not absolute") {
      t.Fatalf("expected relative Unowned path error, got: %v", err)
    }
  })
}
