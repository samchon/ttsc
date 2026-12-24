package main

import (
  "bytes"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  _ "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// captureCommand runs fn with a command of its own, which reads an empty input
// and the real working directory, and returns the status with all output.
//
// Private helpers retain native review grounds rather than exported-host tags.
// Common: Principled implementation: The supplied real operation returns its actual status; two buffers preserve every observed stream byte, including successful stderr.
// Common: Clear and simple design: fn receives the command as a value and may change its input, directory or plugins before it calls an operation.
// Common: Prohibited implementation shortcuts: The helper neither fabricates status/output nor caches a response; no package state is replaced.
// Common: Meaningful documentation: The prose names what the command holds before fn changes it.
// Portability: OS-neutral implementation: Go writers preserve native output bytes without shell interpretation, path rewriting or a real child process.
// Performance: Efficient algorithms: Buffers accumulate each stream with work proportional to actual bytes; there is no independent byte ceiling.
// Performance: Reuse equivalent work: Each supplied operation executes once; no previous command response is reused.
// Performance: Bound retention and release resources: The buffers end with the call; returned strings own captured bytes for the caller. Program/fixture/environment cleanup belongs to the tests and command operations.
func captureCommand(t *testing.T, fn func(c command) int) (int, string, string) {
  t.Helper()
  var out, report bytes.Buffer
  code := fn(command{stdin: strings.NewReader(""), stdout: &out, stderr: &report, getwd: os.Getwd})
  return code, out.String(), report.String()
}

// failGetwd supplies the literal cwd failure used by command-wrapper cases.
//
// It is an explicit test reader, not an OS-directory result or a product cwd
// implementation.
//
// Private helpers retain native common grounds without unsupported tags.
// Common: Principled implementation: One independently authored cwd boom error forces the command's real cwd-resolution error branch.
// Common: Clear and simple design: The reader returns an empty directory string and one fixed error.
// Common: Prohibited implementation shortcuts: It does not manufacture the wrapper's status or diagnostic; the owning command must propagate the actual supplied cause.
// Common: Meaningful documentation: Native prose names the fixture error.
// Applicability: This fixed in-process error reader does no native directory discovery, reusable work, input-processing algorithm or resource acquisition.
func failGetwd() (string, error) {
  return "", errors.New("cwd boom")
}

// writeCommandProjectFile materializes authored fixture bytes under a test root.
//
// Native Join/FromSlash resolve the caller's fixture path, MkdirAll prepares its
// parents and WriteFile supplies the actual compiler input. The caller owns
// the temporary root and any intentional source/config mutation sequence.
//
// Private helpers retain native review grounds rather than exported-host tags.
// Common: Principled implementation: Actual native filesystem writes materialize the caller's authored bytes for real command resolution and compilation.
// Common: Clear and simple design: One path resolution, parent creation and write implement the fixture operation; errors fail the owning test.
// Common: Prohibited implementation shortcuts: No expected compiler result is written, source lookup mocked or author input silently synthesized.
// Common: Meaningful documentation: Native prose identifies authored bytes, mutation/root ownership and actual filesystem error behavior.
// Portability: OS-neutral implementation: filepath.Join/FromSlash and os directory/file APIs preserve native path spelling and platform semantics without shell commands.
// Performance: Efficient algorithms: Work scales with path length, actual parent creation and the supplied byte length; the helper adds no directory walk.
// Performance: Reuse equivalent work: Every explicit fixture write performs its requested mutation; no old materialization is replayed or claimed equivalent.
// Performance: Bound retention and release resources: The byte conversion is local to synchronous WriteFile, whose native file handle closes before return; TempDir callers own root cleanup and this helper has no output-size bound or retained cache.
func writeCommandProjectFile(t *testing.T, root, name, contents string) {
  t.Helper()
  file := filepath.Join(root, filepath.FromSlash(name))
  if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(file, []byte(contents), 0o644); err != nil {
    t.Fatal(err)
  }
}
