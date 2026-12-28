package configloader

import (
  "crypto/sha256"
  "fmt"
  "os"
  "path/filepath"
  "reflect"
  "runtime"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestAJSONConfigNeedsNoProcess verifies what a load answers without a program:
// for JSON, for a file that is none and for a name of no format.
//
// The observations of a failure decide when a host tries again. An absent file is
// proven absent, while a folder with the name of the config is not. A device would
// give no bytes to a plain reader, or let it wait for a writer.
//
//  1. Load JSON with and without a byte order mark, broken JSON, a missing file, a
//     folder and an unknown extension.
//  2. On POSIX, load a link to a file, and one device by each format.
//  3. Compare the value, the error and every observation.
//
// @evidence contracts/testing.md#behavioral-verification The production load reads ordinary files, and an edge without functions would end the test at the first step outside.
// @evidence contracts/testing.md#independent-expectations The digest is computed from the written bytes, filepath.EvalSymlinks gives the physical path, and the messages are written out.
// @evidence contracts/testing.md#distinguishing-cases A proven absence, a name without a proof and a name that was never looked for differ in their observations. A link to a file loads where one to a device does not.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary files and the null device. The edge has no process.
func TestAJSONConfigNeedsNoProcess(t *testing.T) {
  root := realTempDir(t)
  seen := func(path string, body *string, value any) configevaluations.Evaluation {
    want := configevaluations.Evaluation{Complete: true, Inputs: []string{path}, Value: value}
    want.Hashes, want.Realpaths = map[string]*string{path: nil}, map[string]*string{path: nil}
    if body != nil {
      digest := fmt.Sprintf("%x", sha256.Sum256([]byte(*body)))
      physical, err := filepath.EvalSymlinks(path)
      if err != nil {
        t.Fatal(err)
      }
      want.Hashes[path], want.Realpaths[path] = &digest, &physical
    }
    return want
  }
  load := func(name, path string, want configevaluations.Evaluation, message string) {
    t.Helper()
    got, err := (&Loader{Plugin: "sample"}).load(edge{}, path, root)
    if message == "" && err != nil || message != "" && (err == nil || !strings.HasPrefix(err.Error(), "@ttsc/sample: "+message)) {
      t.Errorf("%s: %v, want %q", name, err, message)
    }
    if !reflect.DeepEqual(got, want) {
      t.Errorf("%s: %+v, want %+v", name, got, want)
    }
  }
  value := map[string]any{"names": []any{"one"}}
  for _, row := range []struct {
    name, body string
    value      any
    message    string
  }{
    {"plain.json", `{"names":["one"]}`, value, ""},
    {"marked.JSON", "\uFEFF" + `{"names":["one"]}`, value, ""},
    {"text.json", `"text"`, "text", ""},
    {"broken.json", `{"names":`, nil, "parse config file " + filepath.Join(root, "broken.json") + ": unexpected end of JSON input"},
  } {
    path := filepath.Join(root, row.name)
    writeFile(t, path, row.body)
    load(row.name, path, seen(path, &row.body, row.value), row.message)
  }
  missing, folder, unknown := filepath.Join(root, "missing.json"), filepath.Join(root, "folder.json"), filepath.Join(root, "plugin.config.YAML")
  if err := os.Mkdir(folder, 0o755); err != nil {
    t.Fatal(err)
  }
  load("a missing file", missing, seen(missing, nil, nil), "read config file "+missing+": ")
  load("a folder", folder, configevaluations.Evaluation{Complete: true, Inputs: []string{folder}}, "read config file "+folder+": ")
  load("an unknown extension", unknown, configevaluations.Evaluation{Complete: true}, `unsupported config file extension ".yaml" for `+unknown)

  if runtime.GOOS == "windows" {
    return // A symbolic link needs a privilege there, and no device lies in a folder.
  }
  body := `{"names":["one"]}`
  linked := filepath.Join(root, "linked.json")
  if err := os.Symlink(filepath.Join(root, "plain.json"), linked); err != nil {
    t.Fatal(err)
  }
  load("a link to a file", linked, seen(linked, &body, value), "")
  for extension, message := range map[string]string{
    ".json": "read config file DEVICE: expected a regular file",
    ".cjs":  "config file DEVICE must be a regular file",
    ".ts":   "config file DEVICE must be a regular file",
  } {
    device := filepath.Join(root, "device"+extension)
    if err := os.Symlink(os.DevNull, device); err != nil {
      t.Fatal(err)
    }
    load("a device as "+extension, device, configevaluations.Evaluation{Complete: true, Inputs: []string{device}}, strings.Replace(message, "DEVICE", device, 1))
  }
}

// reports is a Reporter that writes down each call.
type reports []string

func (r *reports) add(kind, file string, value *string) {
  if value == nil {
    *r = append(*r, kind+" "+file+" absent")
    return
  }
  *r = append(*r, kind+" "+file+" "+*value)
}

func (r *reports) ReportHostInput(file string)                       { *r = append(*r, "input "+file) }
func (r *reports) ReportHostInputHash(file string, hash *string)     { r.add("hash", file, hash) }
func (r *reports) ReportHostInputRealpath(file string, path *string) { r.add("path", file, path) }
func (r *reports) ReportObservationIncomplete()                      { *r = append(*r, "incomplete") }

// TestReportsKeepAMissingProofApart verifies what a host hears of an evaluation.
//
// A host reuses its answer by these reports. An input without a proof that were
// reported as absent would keep an answer while the file changes.
//
//  1. Report a complete evaluation, the same one as incomplete and an empty one.
//  2. Compare every report in its order.
//
// @evidence contracts/testing.md#behavioral-verification The calls that a host receives are compared as a whole.
// @evidence contracts/testing.md#independent-expectations Each report is written out.
// @evidence contracts/testing.md#distinguishing-cases A proven file, a proven absence and an input without a proof stand in one evaluation. An evaluation without inputs differs by its completeness alone.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over values.
func TestReportsKeepAMissingProofApart(t *testing.T) {
  want := []string{"input kept", "hash kept digest", "path kept physical", "input absent", "hash absent absent", "path absent absent", "input moved"}
  partial := answeredEvaluation()
  partial.Complete = false
  for _, row := range []struct {
    name       string
    evaluation configevaluations.Evaluation
    want       []string
  }{
    {"complete", answeredEvaluation(), want},
    {"incomplete", partial, append(slices.Clone(want), "incomplete")},
    {"without inputs", configevaluations.Evaluation{Complete: true}, nil},
    {"unknown", configevaluations.Evaluation{}, []string{"incomplete"}},
  } {
    var got reports
    Report(row.evaluation, &got)
    if !slices.Equal([]string(got), row.want) {
      t.Errorf("%s: the reports are %q, want %q", row.name, got, row.want)
    }
  }
}
