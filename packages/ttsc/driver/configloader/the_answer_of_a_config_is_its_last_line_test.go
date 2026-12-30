package configloader

import (
  "errors"
  "os/exec"
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestTheAnswerOfAConfigIsItsLastLine verifies what each end of the process
// becomes.
//
// A failure is worth another evaluation only after one of its inputs changed, so
// it has to keep them. An answer without observations would be taken for a config
// without inputs and never be evaluated again.
//
//  1. End the process of a JavaScript and of a TypeScript config in each way.
//  2. Compare the error and the observations.
//  3. Require that a cause without a reason of the program stays in the error.
//
// @evidence contracts/testing.md#behavioral-verification The production load reads literal output and errors, and gives the text that a user reads.
// @evidence contracts/testing.md#independent-expectations Outputs follow the protocol that the program writes, and each error is written out.
// @evidence contracts/testing.md#distinguishing-cases A failure with a reason and inputs, with a reason alone and without one differ. Printed lines before the answer stand beside text on its line and after it. An answer lacks one part at a time.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. The process is a supplied function.
func TestTheAnswerOfAConfigIsItsLastLine(t *testing.T) {
  shedTools(t)
  root := realTempDir(t)
  folder := filepath.Join(root, "loader")
  const value = `"value":{"names":["one"]}`
  refused := strings.Replace(answered, value, `"__ttscLoaderError":"the reason"`, 1)
  without := func(part string) string { return strings.Replace(answered, part, `"other"`, 1) }
  exit := errors.New("exit status 7")
  const (
    absent  = "parse KIND output: config loader must return a value with dependency observations"
    cut     = "parse KIND output: unexpected end of JSON input"
    printed = "parse KIND output: invalid character 'p' looking for beginning of value"
  )
  observed := answeredEvaluation()
  observed.Value = nil
  incomplete := answeredEvaluation()
  incomplete.Complete = false
  unknown := configevaluations.Evaluation{}
  for _, format := range []struct{ kind, config string }{
    {"config file", filepath.Join(root, "plugin.config.cjs")},
    {"TypeScript config file", filepath.Join(root, "plugin.config.ts")},
  } {
    for _, row := range []struct {
      name, output string
      ended        error
      want         configevaluations.Evaluation
      message      string
    }{
      {"an answer below printed lines", "{\"value\":1}\nprinted\n" + answered, nil, answeredEvaluation(), ""},
      {"an incomplete observation", strings.Replace(answered, "true", "false", 1), nil, incomplete, ""},
      {"a reason with inputs", refused, exit, observed, "load KIND: the reason"},
      {"a reason below printed lines", "printed\n" + refused, exit, observed, "load KIND: the reason"},
      {"a reason alone", `{"__ttscLoaderError":"the reason"}`, exit, unknown, "load KIND: the reason"},
      {"no output", ``, exit, unknown, "load KIND: exit status 7"},
      {"a cut output", `half an ans`, exit, unknown, "load KIND: exit status 7"},
      {"a value and a failure", `{"value":{}}`, exit, unknown, "load KIND: exit status 7"},
      {"no program", ``, exec.ErrNotFound, unknown, "load KIND: " + exec.ErrNotFound.Error()},
      {"a reason without a failure", refused, nil, observed, "parse KIND output: the reason"},
      {"success without output", ``, nil, unknown, cut},
      {"success with a cut answer", answered[:40], nil, unknown, cut},
      {"text on the line of the answer", "printed" + answered, nil, unknown, printed},
      {"text after the answer", answered + "\nprinted", nil, unknown, printed},
      {"no value", without(`"value"`), nil, unknown, absent},
      {"no completeness", without(`"complete"`), nil, unknown, absent},
      {"no digests", without(`"hashes"`), nil, unknown, absent},
      {"no inputs", without(`"inputs"`), nil, unknown, absent},
      {"no physical paths", without(`"realpaths"`), nil, unknown, absent},
      {"a value that Go cannot hold", strings.Replace(answered, value, `"value":1e999`, 1), nil, unknown,
        "parse KIND output: json: cannot unmarshal number 1e999 into Go value of type float64"},
    } {
      loader := &Loader{Plugin: "sample"}
      got, err := loader.load(supplied(folder, func(*exec.Cmd) ([]byte, error) { return []byte(row.output), row.ended }), format.config, root)
      message := ""
      if err != nil {
        message = err.Error()
      }
      want := row.message
      if want != "" {
        want = "@ttsc/sample: " + strings.Replace(want, "KIND", format.kind+" "+format.config, 1)
      }
      if message != want || !reflect.DeepEqual(got, row.want) {
        t.Errorf("%s of a %s: %+v and %q, want %+v and %q", row.name, format.kind, got, message, row.want, want)
      }
      if row.ended != nil && !strings.HasSuffix(want, "the reason") && !errors.Is(err, row.ended) {
        t.Errorf("%s of a %s lost its cause: %v", row.name, format.kind, err)
      }
      requireNoFolder(t, row.name, folder)
    }
  }
}
