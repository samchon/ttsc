package configloader

import (
  "encoding/json"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/resolutioninputs"
)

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
