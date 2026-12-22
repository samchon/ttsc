package ttsc_test

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// TestUtilityNoEmitSuppressesOutput verifies the utility build entrypoint
// honors `--noEmit`.
//
// This utility regression runs through the package-level host fixture rather
// than a production-package test file. The assertions keep plugin behavior
// tied to observable transform output or diagnostics.
//
// 1. Create a valid project with an outDir.
// 2. Run utility build with `--noEmit`.
// 3. Assert the command succeeds without writing JavaScript output.
//
// @evidence contracts/testing.md#behavioral-verification RunBuild with --noEmit succeeds and leaves the independently named bin/index.js absent; other possible output files are not enumerated.
// @evidence contracts/testing.md#independent-expectations Authored index.ts and outDir bin establish the expected JavaScript destination; its native ENOENT absence is asserted, not inferred from empty stdout.
// @evidence contracts/testing.md#distinguishing-cases This fresh project owns the suppressed-output side; sibling builds establish positive emission on their separate inputs, not a same-project toggle here.
// @evidence contracts/testing.md#execution-ownership TestUtilityNoEmitSuppressesOutput is a Go unit test in the test/utility process: it calls the utility host entrypoint in-process with captured streams and a temporary project, installing no consumer and starting no product process.
func TestUtilityNoEmitSuppressesOutput(t *testing.T) {
  root := t.TempDir()

  // Scenario setup: the project would emit into bin/ without the forced
  // no-emit option, so any output file is a command-branch regression.
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin"
  },
  "files": ["index.ts"]
}
`)
  writeProjectFile(t, root, "index.ts", `export const value = 1;
`)

  // No-emit assertion: successful validation must not create the configured
  // output file when the caller requested analysis-only behavior.
  code, out, errOut := captureUtilityOutput(t, func() int {
    return utility.RunBuild([]string{
      "--cwd", root,
      "--noEmit",
    })
  })
  if code != 0 {
    t.Fatalf("RunBuild --noEmit failed: code=%d stdout=%q stderr=%q", code, out, errOut)
  }
  if _, err := os.Stat(filepath.Join(root, "bin", "index.js")); !os.IsNotExist(err) {
    t.Fatalf("noEmit should not write JavaScript: %v", err)
  }
}
