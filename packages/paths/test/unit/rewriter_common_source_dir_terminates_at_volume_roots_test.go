package paths_test

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestRewriterCommonSourceDirTerminatesAtVolumeRoots verifies rootDir inference never spins at a root.
//
// Locks the termination contract of `paths.go::commonSourceDir` (#310). The
// previous byte-oriented walk compared `filepath.Dir`'s native result against
// a slash-normalized cursor, so once the shared prefix shrank to a Windows
// volume root ("C:\" vs "C:/") the loop re-normalized the same directory
// forever — a `files` list spanning two volumes hung the sidecar until the
// 10-minute test timeout. The component intersection must instead mirror
// TypeScript-Go's computeCommonSourceDirectoryOfFilenames: stop at the volume
// root, and report "no common root" for cross-volume inputs.
//
// 1. Intersect files that share only a volume root, and files on two volumes.
// 2. Assert the volume root (with separator) and "" respectively.
// 3. Assert POSIX roots and case-only differences keep the same contract.
//
// @evidence contracts/testing.md#behavioral-verification Calls pathsCommonSourceDir for literal Windows/POSIX paths and asserts the common root/directory or empty result. A walk that never ends fails by the limit of go test, which prints its stack.
// @evidence contracts/testing.md#independent-expectations TypeScript-Go common-source semantics intersect path components under the requested case rule; literal volume/POSIX expectations are independent of the helper.
// @evidence contracts/testing.md#distinguishing-cases Owns shared volume root, disjoint volumes, drive-letter case, POSIX root/nesting, singleton and empty input.
// @evidence contracts/testing.md#execution-ownership Unit entry TestRewriterCommonSourceDirTerminatesAtVolumeRoots is selected from test/unit by the utility runner unit overlay. Runs pathsCommonSourceDir through linkname in the same Go process with strings; no real volumes or compiler project are needed.
func TestRewriterCommonSourceDirTerminatesAtVolumeRoots(t *testing.T) {
  cases := []struct {
    name     string
    files    []string
    expected string
  }{
    {"windows volume root", []string{"C:/alpha/main.ts", "C:/beta/util.ts"}, "C:/"},
    {"windows cross volume", []string{"C:/alpha/main.ts", "D:/beta/util.ts"}, ""},
    {"windows drive letter case", []string{"c:/alpha/main.ts", "C:/alpha/util.ts"}, "c:/alpha"},
    {"posix root", []string{"/alpha/main.ts", "/beta/util.ts"}, "/"},
    {"posix nested", []string{"/repo/src/main.ts", "/repo/src/lib/util.ts"}, "/repo/src"},
    {"single file", []string{"/repo/src/main.ts"}, "/repo/src"},
    {"empty", nil, ""},
  }
  for _, c := range cases {
    if got := pathsCommonSourceDir(c.files, "/", shimtspath.CaseInsensitive); got != c.expected {
      t.Fatalf("%s: commonSourceDir mismatch: got %q, expected %q", c.name, got, c.expected)
    }
  }
}
