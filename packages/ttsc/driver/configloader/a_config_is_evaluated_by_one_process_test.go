package configloader

import (
  "encoding/json"
  "errors"
  "io"
  "io/fs"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "slices"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/resolutioninputs"
)

// answered is an answer of the program with every kind of observation: a file, an
// absent one and one that moved, which has no proof.
const answered = `{"value":{"names":["one"]},"complete":true,"hashes":{"kept":"digest","absent":null},"inputs":["kept","absent","moved"],"realpaths":{"kept":"physical","absent":null}}`

// answeredEvaluation returns what a load makes of answered.
func answeredEvaluation() configevaluations.Evaluation {
  digest, physical := "digest", "physical"
  return configevaluations.Evaluation{
    Complete:  true,
    Hashes:    map[string]*string{"kept": &digest, "absent": nil},
    Inputs:    []string{"kept", "absent", "moved"},
    Realpaths: map[string]*string{"kept": &physical, "absent": nil},
    Value:     map[string]any{"names": []any{"one"}},
  }
}

// supplied returns an edge whose loader folder is folder and whose process is
// run. It links nothing.
func supplied(folder string, run func(*exec.Cmd) ([]byte, error)) edge {
  return edge{
    createFolder: func(string) (string, error) { return folder, os.Mkdir(folder, 0o755) },
    linkModules:  func(string, string) error { return nil },
    run:          run,
    writeFile:    os.WriteFile,
  }
}

// requireNoFolder reports a loader folder that a load left, and removes it.
func requireNoFolder(t *testing.T, label, folder string) {
  t.Helper()
  if _, err := os.Stat(folder); !errors.Is(err, fs.ErrNotExist) {
    t.Errorf("%s: the loader folder remains: %v", label, err)
    os.RemoveAll(folder)
  }
}

// TestAConfigIsEvaluatedByOneProcess verifies the exact request that evaluates an
// executable config.
//
// Nothing else says what the process is to do: a wrong argument runs another
// file, and a loader without the recorder reports no input. What the program does
// is proven by test_config_loader_program_answers_every_evaluation.
//
//  1. Load a config of each executable extension from a project with its tools.
//  2. Compare the arguments, the environment, the streams, the text that the
//     program gets and the files of a typed config's loader.
//  3. Require one process, its value with every observation, and no folder left.
//
// @evidence contracts/testing.md#behavioral-verification The production load builds the command that would start, and the test reads it at the place where it would.
// @evidence contracts/testing.md#independent-expectations Arguments and the loader are written out here. Only the program and the recorder, which are sources of their own, are taken from their place.
// @evidence contracts/testing.md#distinguishing-cases Three JavaScript and three TypeScript extensions, one in capitals, take two different ways. The reader of the plugin stands in both, and its checks in the project of the typed ones.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders. The process is a supplied function.
func TestAConfigIsEvaluatedByOneProcess(t *testing.T) {
  shedTools(t)
  root := realTempDir(t)
  node := filepath.Join(root, "node-of-the-host.exe")
  t.Setenv("TTSC_NODE_BINARY", node)
  t.Setenv("NODE_PATH", "inherited")
  compiler := installCompiler(t, root)
  launcher := filepath.Join(root, "node_modules", "ttsc", "lib", "launcher", "ttsx.js")
  writeFile(t, launcher, "")
  writeFile(t, filepath.Join(root, "node_modules", "ttsc", "package.json"), `{"name":"ttsc"}`)
  folder := filepath.Join(root, "loader")
  const reader = "module.exports = (exported) => exported.default;"
  quote := func(text string) string {
    encoded, err := json.Marshal(text)
    if err != nil {
      t.Fatal(err)
    }
    return string(encoded)
  }
  read := func(path string) string {
    body, err := os.ReadFile(path)
    if err != nil {
      t.Fatal(err)
    }
    return string(body)
  }
  module := func(source string) string {
    return "(function (module) {\n" + source + "\nreturn module.exports;\n})({ exports: {} })"
  }
  evaluation := read("config_evaluation.cjs")

  for _, extension := range []string{".js", ".cjs", ".mjs", ".ts", ".cts", ".MTS"} {
    config := filepath.Join(root, "plugin.config"+extension)
    runs, linked := 0, ""
    outside := supplied(folder, func(command *exec.Cmd) ([]byte, error) {
      runs++
      stdin := ""
      if command.Stdin != nil {
        body, err := io.ReadAll(command.Stdin)
        if err != nil {
          t.Fatal(err)
        }
        stdin = string(body)
      }
      wantArgs := []string{node, "--input-type=commonjs", "-", config}
      wantStdin := "process.argv.splice(1, 1);\n" + module(evaluation) + ".runScriptConfigLoader(\n" +
        module(resolutioninputs.Recorder) + ",\nprocess,\n" + module(reader) + ",\n);\n"
      if strings.HasSuffix(strings.ToLower(extension), "ts") {
        in := func(name string) string { return filepath.Join(folder, name) }
        wantStdin = ""
        wantArgs = []string{
          node, launcher,
          "--project", in("tsconfig.json"),
          "--cwd", folder,
          "--cache-dir", in("cache"),
          "--no-plugins",
          "--binary", compiler,
          in("loader.mts"),
        }
        for name, want := range map[string]string{
          "ttsc-resolution-inputs.cjs": resolutioninputs.Recorder,
          "ttsc-config-evaluation.cjs": evaluation,
          "ttsc-config-reader.cjs":     reader,
          "tsconfig.json":              Project(in("loader.mts"), config, folder, map[string]any{"strict": false}),
          "loader.mts": "// @ts-nocheck\nimport { createRequire } from \"node:module\";\n\n" +
            "const load = (file) => createRequire(file)(file);\n" +
            "load(" + quote(in("ttsc-config-evaluation.cjs")) + ").runConfigLoader(\n" +
            "  load(" + quote(in("ttsc-resolution-inputs.cjs")) + "),\n  process,\n" +
            "  load(" + quote(in("ttsc-config-reader.cjs")) + "),\n" +
            "  () => import(\"../plugin.config" + extension + "\"),\n);\n",
        } {
          if text := read(in(name)); text != want {
            t.Errorf("%s: %s holds:\n%s\nwant:\n%s", extension, name, text, want)
          }
        }
        if linked != root+" into "+folder {
          t.Errorf("%s: linked the packages of %q", extension, linked)
        }
      }
      if !slices.Equal(command.Args, wantArgs) {
        t.Errorf("%s: the command is %q, want %q", extension, command.Args, wantArgs)
      }
      if stdin != wantStdin {
        t.Errorf("%s: the program gets:\n%s", extension, stdin)
      }
      if !slices.Equal(command.Env, Environment(config)) {
        t.Errorf("%s: the environment is not the one of its config", extension)
      }
      // What a config prints reaches the user while it runs, and never the answer.
      if command.Stderr != os.Stderr || command.Stdout != nil || command.Dir != "" {
        t.Errorf("%s: stderr=%v stdout=%v dir=%q", extension, command.Stderr, command.Stdout, command.Dir)
      }
      return []byte("\n" + answered), nil
    })
    outside.linkModules = func(folder, source string) error {
      linked = source + " into " + folder
      return nil
    }
    loader := &Loader{Plugin: "sample", Reader: reader, Checks: map[string]any{"strict": false}}
    got, err := loader.load(outside, config, root)
    if want := answeredEvaluation(); err != nil || runs != 1 || !reflect.DeepEqual(got, want) {
      t.Errorf("%s: %d processes gave %+v and %v, want %+v", extension, runs, got, err, want)
    }
    requireNoFolder(t, extension, folder)
  }
}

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

// TestAFailedPreparationStartsNoProcess verifies the end of a load whose loader
// could not be written.
//
// A process with half of its files would fail for a reason that the user cannot
// repair, and its folder would stay in the store of the project.
//
//  1. Refuse the folder, the link and each of the five files.
//  2. Load a typed config by a relative path, and from a folder that no import
//     leads out of.
//  3. Compare the error and require no process, no later step and no folder.
//
// @evidence contracts/testing.md#behavioral-verification The production load meets the refusal at each step that writes.
// @evidence contracts/testing.md#independent-expectations The number of files and each message are written out.
// @evidence contracts/testing.md#distinguishing-cases Every step fails alone. A relative config is refused before the first step, which the empty edge would show.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders. The refusals are supplied.
func TestAFailedPreparationStartsNoProcess(t *testing.T) {
  shedTools(t)
  root := realTempDir(t)
  config, folder := filepath.Join(root, "plugin.config.ts"), filepath.Join(root, "loader")
  broken := errors.New("disk refused")
  load := func(outside edge, config string) error {
    outside.run = func(*exec.Cmd) ([]byte, error) {
      t.Error("a process started without its loader")
      return nil, nil
    }
    got, err := (&Loader{Plugin: "sample"}).load(outside, config, root)
    if !reflect.DeepEqual(got, configevaluations.Evaluation{}) {
      t.Errorf("a failed preparation observed %+v", got)
    }
    return err
  }

  refusing := supplied(folder, nil)
  refusing.createFolder = func(string) (string, error) { return "", broken }
  if err := load(refusing, config); !errors.Is(err, broken) || err.Error() != "@ttsc/sample: create config loader tempdir: disk refused" {
    t.Errorf("a refused folder: %v", err)
  }
  refusing = supplied(folder, nil)
  refusing.linkModules = func(string, string) error { return broken }
  if err := load(refusing, config); !errors.Is(err, broken) || err.Error() != "@ttsc/sample: disk refused" {
    t.Errorf("a refused link: %v", err)
  }
  requireNoFolder(t, "a refused link", folder)
  for refusal := 1; refusal <= 5; refusal++ {
    writes := 0
    outside := supplied(folder, nil)
    outside.writeFile = func(path string, body []byte, mode os.FileMode) error {
      if writes++; writes == refusal {
        return broken
      }
      return os.WriteFile(path, body, mode)
    }
    want := "@ttsc/sample: write config loader: disk refused"
    if refusal == 5 {
      want = "@ttsc/sample: write config loader tsconfig: disk refused"
    }
    if err := load(outside, config); !errors.Is(err, broken) || err.Error() != want || writes != refusal {
      t.Errorf("file %d: %v after %d writes, want %q", refusal, err, writes, want)
    }
    requireNoFolder(t, want, folder)
  }

  if err := load(edge{}, "plugin.config.ts"); err == nil || err.Error() != "@ttsc/sample: resolve relative config import plugin.config.ts: expected an absolute config path" {
    t.Errorf("a relative config: %v", err)
  }
  // The loader removes its folder at the end, so the relative one lies in a
  // folder of the test.
  t.Chdir(root)
  relative := supplied("loader", nil)
  if err := load(relative, config); err == nil || !strings.HasPrefix(err.Error(), "@ttsc/sample: resolve relative config import "+config+": ") {
    t.Errorf("a relative folder: %v", err)
  }
  requireNoFolder(t, "a relative folder", folder)
}

// TestALoaderImportsItsConfigByARelativeName verifies the name by which the
// loader imports a config.
//
// Without a dot at its start the name stands for a package, so a config below the
// folder would be looked for in `node_modules`.
//
//  1. Ask for the name from beside, above and below the config.
//  2. Compare the name.
//
// @evidence contracts/testing.md#behavioral-verification The text that the loader imports is compared.
// @evidence contracts/testing.md#independent-expectations Each name is written out with slashes.
// @evidence contracts/testing.md#distinguishing-cases A folder whose own name begins with two dots differs from the folder above.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over paths. Nothing is read.
func TestALoaderImportsItsConfigByARelativeName(t *testing.T) {
  root := t.TempDir()
  config := filepath.Join(root, "project", "plugin.config.ts")
  for _, row := range []struct{ folder, config, want string }{
    {filepath.Join(root, "project"), config, "./plugin.config.ts"},
    {root, config, "./project/plugin.config.ts"},
    {filepath.Join(root, "loader"), config, "../project/plugin.config.ts"},
    {root, filepath.Join(root, "..project", "plugin.config.ts"), "./..project/plugin.config.ts"},
  } {
    if got, err := importSpecifier(row.folder, row.config); err != nil || got != row.want {
      t.Errorf("%s from %s: %q and %v, want %q", row.config, row.folder, got, err, row.want)
    }
  }
}

// TestALoadPreparesItsFolderBesideTheConfig verifies what a load does by itself
// outside this process, up to the start of the program.
//
// Each other unit supplies these steps. Here the folder has to have the name of
// its plugin, by which leftovers are found, and to lie in the store that the host
// names. A program that a config started may hold the output, so the wait for it
// has an end.
//
//  1. Load a typed config without and with a store of the host, and read the
//     prepared folder at the start of the process.
//  2. Run a program that does not exist by the same way.
//
// @evidence contracts/testing.md#behavioral-verification The folder, the link and the files are the ones that the program would find.
// @evidence contracts/testing.md#independent-expectations os.SameFile compares the place, and the name and the bound are written out.
// @evidence contracts/testing.md#distinguishing-cases The variable of the store alone moves the folder.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders. os/exec refuses the absent program before a process exists.
func TestALoadPreparesItsFolderBesideTheConfig(t *testing.T) {
  shedTools(t)
  root := realTempDir(t)
  writeFile(t, filepath.Join(root, "node_modules", "ttsc", "package.json"), `{"name":"ttsc"}`)
  for _, store := range []string{"", t.TempDir()} {
    identities := filepath.Join(store, "identities")
    if store != "" {
      if err := os.Mkdir(identities, 0o755); err != nil {
        t.Fatal(err)
      }
    }
    t.Setenv("TTSC_NATIVE_PLUGIN_RECORD_ROOT", store)
    loader := &Loader{Plugin: "sample"}
    outside, prepared := loader.native(), ""
    outside.run = func(command *exec.Cmd) ([]byte, error) {
      prepared = filepath.Dir(command.Args[len(command.Args)-1])
      for _, name := range []string{"loader.mts", "tsconfig.json", "node_modules/ttsc/package.json"} {
        if _, err := os.Stat(filepath.Join(prepared, filepath.FromSlash(name))); err != nil {
          t.Errorf("the prepared folder misses %s: %v", name, err)
        }
      }
      parent, parentErr := os.Stat(filepath.Dir(prepared))
      own, ownErr := os.Stat(identities)
      if stored := parentErr == nil && ownErr == nil && os.SameFile(parent, own); stored != (store != "") {
        t.Errorf("with the store %q the folder is %q", store, prepared)
      }
      return []byte(answered), nil
    }
    if _, err := loader.load(outside, filepath.Join(root, "plugin.config.ts"), root); err != nil {
      t.Errorf("with the store %q: %v", store, err)
    }
    if !strings.HasPrefix(filepath.Base(prepared), "ttsc-sample-config-") {
      t.Errorf("the folder is %q", prepared)
    }
    requireNoFolder(t, "the folder of the load", prepared)
  }

  absent := exec.Command("ttsc-absent-program")
  if output, err := (&Loader{}).native().run(absent); !errors.Is(err, exec.ErrNotFound) || len(output) != 0 {
    t.Errorf("an absent program: %q and %v", output, err)
  }
  if absent.WaitDelay != time.Second {
    t.Errorf("the output of an ended process is waited for %v, want one second", absent.WaitDelay)
  }
}
