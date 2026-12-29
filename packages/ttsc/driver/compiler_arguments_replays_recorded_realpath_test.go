package driver

import (
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestCompilerArgumentsReplaysRecordedRealpath verifies that
// Program.CompilerArgumentsAreCurrent actually queries Realpath on its replay
// ledger when a recorded compiler argument carries a Realpath observation.
//
//  1. Create a real temporary file and capture its DefaultFS Realpath answer.
//  2. Construct a Program holding one compilerArgument with that recorded
//     realpath (and no read or directory predicate).
//  3. Require CompilerArgumentsAreCurrent to return true when the recorded
//     realpath matches disk, and false when the recorded realpath differs.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Program.CompilerArgumentsAreCurrent directly against DefaultFS over a real temporary file.
// @evidence contracts/testing.md#independent-expectations Expected true for the actual physical path and false for a mismatched path come directly from the realpath replay contract.
// @evidence contracts/testing.md#distinguishing-cases Isolates a realpath-only recorded argument so a missing current.Realpath call cannot be masked by ReadFile or DirectoryExists.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir with no subprocesses.
func TestCompilerArgumentsReplaysRecordedRealpath(t *testing.T) {
  t.Parallel()
  dir := t.TempDir()
  file := filepath.Join(dir, "args.rsp")
  if err := os.WriteFile(file, []byte("--strict\n"), 0o600); err != nil {
    t.Fatal(err)
  }
  rooted, ok := shimtspath.TryRootedPathFromAbsolute(shimtspath.NormalizePath(file))
  if !ok {
    t.Fatalf("failed to root path %q", file)
  }
  baseline := inputledger.New(DefaultFS())
  baseline.Realpath(rooted)
  proved, failure := baseline.Prove(string(rooted))
  if failure != "" || proved.Realpath == nil || !proved.Realpath.OK {
    t.Fatalf("failed to capture baseline realpath: failure=%q obs=%+v", failure, proved)
  }

  matching := &Program{
    inputObserver: baseline,
    compilerArguments: []compilerArgumentObservation{{
      path:     rooted,
      realpath: proved.Realpath,
      complete: true,
    }},
  }
  if !matching.CompilerArgumentsAreCurrent() {
    t.Fatal("CompilerArgumentsAreCurrent returned false for an unchanged realpath-only argument")
  }

  moved := &Program{
    inputObserver: baseline,
    compilerArguments: []compilerArgumentObservation{{
      path:     rooted,
      realpath: &TransformInputRealpathObservation{OK: true, Path: filepath.Join(dir, "other.rsp")},
      complete: true,
    }},
  }
  if moved.CompilerArgumentsAreCurrent() {
    t.Fatal("CompilerArgumentsAreCurrent returned true for a mismatched realpath argument")
  }
}
