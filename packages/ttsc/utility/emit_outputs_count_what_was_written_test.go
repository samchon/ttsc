package utility

import (
  "errors"
  "slices"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitOutputsCountWhatWasWritten verifies how one emit ends.
//
// A source map that never met the file it describes must fail the build, also
// when the compiler itself reported nothing. The reported number of files must
// name those that exist.
//
//  1. Emit two files, one of them twice, one that the writer refuses and one
//     that the compiler skips.
//  2. End the emit and its completion each with and without an error.
//  3. Require the count, the compiler's diagnostics, the first error and one
//     completion after the last write.
//
// @evidence contracts/testing.md#behavioral-verification The production coordinator runs over an authored emitter and writer whose calls are recorded.
// @evidence contracts/testing.md#independent-expectations Two distinct files are written in every case, and the error to report is authored for each pair of ends.
// @evidence contracts/testing.md#distinguishing-cases A repeated, a refused and a skipped write are not further files. A failed emit still completes, and its error is not replaced.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. No Program is loaded and nothing is written.
func TestEmitOutputsCountWhatWasWritten(t *testing.T) {
  t.Parallel()
  refused, failed, unfinished := errors.New("refused"), errors.New("failed"), errors.New("unfinished")
  for _, c := range []struct {
    name            string
    emitted, finish error
    want            error
  }{
    {"both succeed", nil, nil, nil},
    {"the emit fails", failed, nil, failed},
    {"the completion fails", nil, unfinished, unfinished},
    {"both fail", failed, unfinished, failed},
  } {
    var calls []string
    write := func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      calls = append(calls, string(name)+"="+text)
      if name == "/refused.js" {
        return refused
      }
      return nil
    }
    finish := func() error {
      calls = append(calls, "finish")
      return c.finish
    }
    count, diags, err := emitOutputs(write, finish, func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      for _, output := range []struct {
        name shimtspath.RootedFilePath
        data *shimcompiler.WriteFileData
        want error
      }{
        {"/one.js", nil, nil},
        {"/two.js", &shimcompiler.WriteFileData{}, nil},
        {"/one.js", nil, nil},
        {"/refused.js", nil, refused},
        {"/skipped.d.ts", &shimcompiler.WriteFileData{SkippedDtsWrite: true}, nil},
      } {
        if err := write(output.name, "text", output.data); err != output.want {
          t.Errorf("%s: writing %s answered %v, want %v", c.name, output.name, err, output.want)
        }
      }
      return []driver.Diagnostic{{Code: 7}}, c.emitted
    })
    if count != 2 || len(diags) != 1 || diags[0].Code != 7 || err != c.want {
      t.Errorf("%s: %d files, %v, %v, want 2 files and %v", c.name, count, diags, err, c.want)
    }
    want := []string{"/one.js=text", "/two.js=text", "/one.js=text", "/refused.js=text", "/skipped.d.ts=text", "finish"}
    if !slices.Equal(calls, want) {
      t.Errorf("%s: calls %q, want %q", c.name, calls, want)
    }
  }
}
