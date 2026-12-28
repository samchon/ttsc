package banner_test

import (
  "errors"
  "io"
  "io/fs"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/resolutioninputs"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestConfigLoaderProcess verifies both sides of the process that evaluates an
// executable banner.config: the exact request the driver makes, and what each
// class of answer becomes.
//
// The driver receives everything it does outside its own memory as a parameter,
// so the process is a function here. The program it would run is proven by
// tests/test-banner, which calls config_evaluation.cjs in process.
//
//  1. Load every script and TypeScript extension, and compare the arguments, environment, input bytes and prepared files.
//  2. Give both formats every class of answer, and compare the text, the reported inputs and the error.
//     Fail each step of the preparation, and require its reason, no process and no leftover directory.
//  3. Load through the driver's own edge up to the process, without and with a record store, and let that edge refuse an absent program and bound the wait for its streams.
//     Load without a pinned Node, with an empty NODE_PATH and from outside every install, and compare the program and the variable.
//  4. Refuse the symbolic link and the junction on each platform, and compare the calls and the error.
//
// @evidence contracts/testing.md#behavioral-verification The production resolver sends the exact command, stdin program, NODE_PATH, loader directory files and streams, and turns each supplied end of the process into the text with its reported inputs or into the error a user reads. Failing preparations start nothing and leave no directory.
// @evidence contracts/testing.md#independent-expectations Arguments, the loader module and the stdin program are written out here, with only the embedded sources read from their files. Answers are literal bytes of the loader's protocol, and errors are literal texts.
// @evidence contracts/testing.md#distinguishing-cases Three script and three TypeScript extensions take different commands. A failed process with a reason and its inputs, with a reason alone, without one, with unreadable output, killed or never found differ. Text on the lines before the answer is ignored, and text on its line or after it is refused. An answer that lacks one observation, an incomplete one and a moved input without proof differ too. The record store variable alone decides where the loader directory lies.
// @evidence contracts/testing.md#execution-ownership The driver runs in the Go test process over ordinary files. The process is a supplied function, and the last step refuses an absent program before any process exists.
func TestConfigLoaderProcess(t *testing.T) {
  shared.ShedConfigToolEnvironment(t)
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  t.Setenv("NODE_PATH", "inherited")
  root := shared.BannerRealpathIfPossible(t.TempDir())
  // A path, because Windows looks for a bare absent name in all of PATH.
  node := filepath.Join(root, "node-of-the-host.exe")
  t.Setenv("TTSC_NODE_BINARY", node)
  compiler := shared.SeedProjectTypeScript(t, root)
  launcher := seedProjectTtsc(t, root)
  evaluation := readFile(t, filepath.Join("..", "..", "driver", "config_evaluation.cjs"))
  const answer = `{"value":{"text":"evaluated"},"complete":true,"hashes":{"kept":"digest","absent":null},"inputs":["kept","absent","moved"],"realpaths":{"kept":"physical","absent":null}}`

  directory := filepath.Join(root, "loader")
  type outcome struct {
    text                      string
    inputs, hashes, realpaths []string
    incomplete                int
  }
  show := func(file string, value *string) string {
    if value == nil {
      return file + " absent"
    }
    return file + " " + *value
  }
  // load evaluates one config through the edge as the plugin does.
  load := func(edge shared.ConfigLoaderEdge, config string) (outcome, error) {
    seen := outcome{}
    text, err := shared.BannerResolveBannerTextWithReporters(
      edge, map[string]any{"configFile": config}, root, "",
      func(file string) { seen.inputs = append(seen.inputs, file) },
      func(file string, hash *string) { seen.hashes = append(seen.hashes, show(file, hash)) },
      func(file string, real *string) { seen.realpaths = append(seen.realpaths, show(file, real)) },
      func() { seen.incomplete++ },
    )
    seen.text = text
    return seen, err
  }
  // edgeOf builds the outside world of one load around its process. The prepared
  // files stay in memory: the disk is the driver's own edge, which comes last.
  prepared := map[string]string{}
  edgeOf := func(run func(*exec.Cmd) ([]byte, error)) shared.ConfigLoaderEdge {
    return shared.ConfigLoaderEdge{
      CreateDirectory: func(string) (string, error) { return directory, os.Mkdir(directory, 0o755) },
      LinkModules: func(target, source string) error {
        if target != directory || source != root {
          t.Errorf("linked the modules of %q into %q", source, target)
        }
        return nil
      },
      Run: run,
      WriteFile: func(name string, data []byte, _ os.FileMode) error {
        prepared[name] = string(data)
        return nil
      },
    }
  }
  answering := func(output string, ended error) shared.ConfigLoaderEdge {
    return edgeOf(func(*exec.Cmd) ([]byte, error) { return []byte(output), ended })
  }
  requireNoDirectory := func(label string) {
    t.Helper()
    if _, err := os.Stat(directory); !errors.Is(err, fs.ErrNotExist) {
      t.Errorf("%s: the loader directory remains: %v", label, err)
      os.RemoveAll(directory)
    }
  }

  evaluated := outcome{
    text:      "evaluated",
    inputs:    []string{"kept", "absent", "moved"},
    hashes:    []string{"kept digest", "absent absent"},
    realpaths: []string{"kept physical", "absent absent"},
  }
  quote := func(text string) string { return mustJSON(t, text) }
  for _, extension := range []string{".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"} {
    config := filepath.Join(root, "banner.config"+extension)
    clear(prepared)
    runs := 0
    got, err := load(edgeOf(func(command *exec.Cmd) ([]byte, error) {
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
      wantStdin := "process.argv.splice(1, 1);\n(function (module) {\n" + evaluation +
        "\nreturn module.exports;\n})({ exports: {} }).runBannerScriptConfigLoader(\n" +
        "(function (module) {\n" + resolutioninputs.Recorder + "\nreturn module.exports;\n})({ exports: {} }),\nprocess);\n"
      if strings.HasSuffix(extension, "ts") {
        loader := filepath.Join(directory, "loader.mts")
        tsconfig := filepath.Join(directory, "tsconfig.json")
        recorder := filepath.Join(directory, "ttsc-resolution-inputs.cjs")
        program := filepath.Join(directory, "ttsc-config-evaluation.cjs")
        wantStdin = ""
        wantArgs = []string{
          node, launcher,
          "--project", tsconfig,
          "--cwd", directory,
          "--cache-dir", filepath.Join(directory, "cache"),
          "--no-plugins",
          "--binary", compiler,
          loader,
        }
        if want := map[string]string{
          recorder: resolutioninputs.Recorder,
          program:  evaluation,
          tsconfig: shared.BannerTypeScriptConfigLoaderTsconfig(loader, config, directory),
          loader: "// @ts-nocheck\nimport { createRequire } from \"node:module\";\n\n" +
            "const recorder = " + quote(recorder) + ";\nconst evaluation = " + quote(program) + ";\n" +
            "createRequire(evaluation)(evaluation).runBannerConfigLoader(\n" +
            "  createRequire(recorder)(recorder),\n  process,\n" +
            "  () => import(\"../banner.config" + extension + "\"),\n);\n",
        }; !reflect.DeepEqual(prepared, want) {
          t.Errorf("%s: prepared files:\n%q\nwant:\n%q", extension, prepared, want)
        }
      }
      if !reflect.DeepEqual(command.Args, wantArgs) {
        t.Errorf("%s: command = %q, want %q", extension, command.Args, wantArgs)
      }
      if stdin != wantStdin {
        t.Errorf("%s: standard input is not the evaluation program:\n%s", extension, stdin)
      }
      nodePath := "NODE_PATH=" + filepath.Join(root, "node_modules") + string(os.PathListSeparator) + "inherited"
      found := 0
      for _, entry := range command.Env {
        if entry == nodePath {
          found++
        }
      }
      if found != 1 || len(command.Env) < len(os.Environ()) {
        t.Errorf("%s: %d of %d variables are %q", extension, found, len(command.Env), nodePath)
      }
      // What a config prints reaches the user as it runs, and never the answer.
      if command.Stderr != os.Stderr || command.Stdout != nil || command.Dir != "" {
        t.Errorf("%s: stderr=%v stdout=%v dir=%q", extension, command.Stderr, command.Stdout, command.Dir)
      }
      return []byte(answer), nil
    }), config)
    if err != nil || runs != 1 || !reflect.DeepEqual(got, evaluated) {
      t.Errorf("%s: %d processes, got %+v err=%v, want %+v", extension, runs, got, err, evaluated)
    }
    requireNoDirectory(extension)
  }

  exit := errors.New("exit status 7")
  killed := errors.New("signal: killed")
  const observations = "config loader must return a value with dependency observations"
  for _, format := range []struct{ kind, config string }{
    {"config file", filepath.Join(root, "banner.config.cjs")},
    {"TypeScript config file", filepath.Join(root, "banner.config.ts")},
  } {
    for _, scenario := range []struct {
      output string
      ended  error
      want   string
    }{
      {strings.Replace(answer, `"value":{"text":"evaluated"}`, `"__ttscLoaderError":"the reason"`, 1), exit, "load KIND: the reason"},
      {`{"__ttscLoaderError":"the reason"}`, exit, "load KIND: the reason"},
      {"printed\n" + strings.Replace(answer, `"value":{"text":"evaluated"}`, `"__ttscLoaderError":"the reason"`, 1), exit, "load KIND: the reason"},
      {answer + "\nprinted", nil, "parse KIND output: invalid character 'p' looking for beginning of value"},
      {``, exit, "load KIND: exit status 7"},
      {`half an ans`, exit, "load KIND: exit status 7"},
      {`{"value":{"text":"late"}}`, killed, "load KIND: signal: killed"},
      {``, exec.ErrNotFound, "load KIND: " + exec.ErrNotFound.Error()},
      {`{"__ttscLoaderError":"the reason"}`, nil, "parse KIND output: the reason"},
      {``, nil, "parse KIND output: unexpected end of JSON input"},
      {answer[:40], nil, "parse KIND output: unexpected end of JSON input"},
      {`printed` + answer, nil, "parse KIND output: invalid character 'p' looking for beginning of value"},
      {strings.Replace(answer, `"value":{"text":"evaluated"},`, "", 1), nil, "parse KIND output: " + observations},
      {strings.Replace(answer, `"value":{"text":"evaluated"}`, `"value":1e999`, 1), nil, "parse KIND output: json: cannot unmarshal number 1e999 into Go value of type float64"},
      {strings.Replace(answer, `"complete":true,`, "", 1), nil, "parse KIND output: " + observations},
      {strings.Replace(answer, `"hashes"`, `"other"`, 1), nil, "parse KIND output: " + observations},
      {strings.Replace(answer, `"inputs"`, `"other"`, 1), nil, "parse KIND output: " + observations},
      {strings.Replace(answer, `"realpaths"`, `"other"`, 1), nil, "parse KIND output: " + observations},
    } {
      got, err := load(answering(scenario.output, scenario.ended), format.config)
      want := "@ttsc/banner: " + strings.Replace(scenario.want, "KIND", format.kind+" "+format.config, 1)
      // The inputs of a failure are what the loader observed, or unknown.
      reported := outcome{incomplete: 1}
      if strings.Contains(scenario.output, `"the reason","complete"`) {
        reported = evaluated
        reported.text = ""
      }
      if err == nil || err.Error() != want || !reflect.DeepEqual(got, reported) {
        t.Errorf("answer %q with %v: got %+v err=%v, want %+v and %q", scenario.output, scenario.ended, got, err, reported, want)
      }
      if scenario.ended != nil && !strings.Contains(scenario.output, "Error") && !errors.Is(err, scenario.ended) {
        t.Errorf("answer %q lost its cause %v", scenario.output, scenario.ended)
      }
      requireNoDirectory(format.kind)
    }
    partial := evaluated
    partial.incomplete = 1
    got, err := load(answering(strings.Replace(answer, "true", "false", 1), nil), format.config)
    if err != nil || !reflect.DeepEqual(got, partial) {
      t.Errorf("an incomplete observation: got %+v err=%v, want %+v", got, err, partial)
    }
    // A process the config started prints before the line of the answer.
    if got, err := load(answering("{\"value\":1}\nprinted\n"+answer, nil), format.config); err != nil || !reflect.DeepEqual(got, evaluated) {
      t.Errorf("an answer below printed lines: got %+v err=%v, want %+v", got, err, evaluated)
    }
  }

  typed := filepath.Join(root, "banner.config.ts")
  broken := errors.New("disk refused")
  for step, want := range []string{
    "@ttsc/banner: create config loader tempdir: disk refused",
    "disk refused",
    "@ttsc/banner: write config loader: disk refused",
    "@ttsc/banner: write config loader: disk refused",
    "@ttsc/banner: write config loader: disk refused",
    "@ttsc/banner: write config loader tsconfig: disk refused",
  } {
    edge := edgeOf(func(*exec.Cmd) ([]byte, error) {
      t.Errorf("step %d failed, and a process started", step)
      return nil, nil
    })
    writes := 0
    write := edge.WriteFile
    edge.WriteFile = func(name string, data []byte, mode os.FileMode) error {
      if writes++; writes == step-1 {
        return broken
      }
      return write(name, data, mode)
    }
    switch step {
    case 0:
      edge.CreateDirectory = func(string) (string, error) { return "", broken }
    case 1:
      edge.LinkModules = func(string, string) error { return broken }
    }
    if _, err := load(edge, typed); err == nil || err.Error() != want || !errors.Is(err, broken) {
      t.Errorf("step %d: err=%v, want %q", step, err, want)
    }
    if step > 0 && writes != step-1 {
      t.Errorf("step %d: %d files were written after the failure", step, writes)
    }
    requireNoDirectory(want)
  }
  // A relative directory has no way to the config that an import could take. It
  // lies below the test's own folder, because the loader removes it at the end.
  t.Chdir(root)
  astray := edgeOf(func(*exec.Cmd) ([]byte, error) {
    t.Error("a process started without an import of the config")
    return nil, nil
  })
  astray.CreateDirectory = func(string) (string, error) { return "ttsc-absent-loader", nil }
  astray.LinkModules = func(string, string) error { return nil }
  if _, err := load(astray, typed); err == nil || !strings.Contains(err.Error(), "resolve relative config import "+typed) {
    t.Errorf("a relative loader directory: %v", err)
  }
  // The edge is empty: a relative path is refused before anything outside.
  if _, err := shared.BannerLoadConfigFileWithInputs(shared.ConfigLoaderEdge{}, "banner.config.ts", root); err == nil || !strings.Contains(err.Error(), "resolve relative config import banner.config.ts") {
    t.Errorf("a relative config path: %v", err)
  }

  native := shared.BannerNativeConfigLoaderEdge()
  run := native.Run
  // A record store the host names holds the directory in its identities.
  for _, store := range []string{"", t.TempDir()} {
    identities := filepath.Join(store, "identities")
    if store != "" {
      if err := os.Mkdir(identities, 0o755); err != nil {
        t.Fatal(err)
      }
    }
    t.Setenv("TTSC_NATIVE_PLUGIN_RECORD_ROOT", store)
    location := ""
    native.Run = func(command *exec.Cmd) ([]byte, error) {
      location = filepath.Dir(command.Args[len(command.Args)-1])
      for _, name := range []string{"loader.mts", "tsconfig.json", "ttsc-resolution-inputs.cjs", "ttsc-config-evaluation.cjs", "node_modules/ttsc/package.json"} {
        if _, err := os.Stat(filepath.Join(location, filepath.FromSlash(name))); err != nil {
          t.Errorf("the prepared directory misses %s: %v", name, err)
        }
      }
      parent, parentErr := os.Stat(filepath.Dir(location))
      own, ownErr := os.Stat(identities)
      if stored := parentErr == nil && ownErr == nil && os.SameFile(parent, own); stored != (store != "") {
        t.Errorf("record store %q: the loader was prepared at %q", store, location)
      }
      return []byte(answer), nil
    }
    if got, err := load(native, typed); err != nil || got.text != "evaluated" {
      t.Errorf("the driver's own edge: %+v err=%v", got, err)
    }
    if _, err := os.Stat(location); !strings.HasPrefix(filepath.Base(location), "ttsc-banner-config-") || !errors.Is(err, fs.ErrNotExist) {
      t.Errorf("the driver's own directory %q: %v", location, err)
    }
  }
  absent := exec.Command("ttsc-absent-program")
  absent.Stderr = os.Stderr
  if output, err := run(absent); !errors.Is(err, exec.ErrNotFound) || len(output) != 0 {
    t.Errorf("an absent program: output=%q err=%v", output, err)
  }
  // A daemon that a config starts can hold the streams of its process open.
  if absent.WaitDelay != time.Second {
    t.Errorf("a config's process that has ended is waited for %v, want one second", absent.WaitDelay)
  }

  // Without a pinned Node both formats run the one on PATH. NODE_PATH holds the
  // modules of the config, the inherited value, or both, and no empty part.
  t.Setenv("TTSC_NODE_BINARY", "")
  outside := t.TempDir()
  for _, scenario := range []struct{ directory, inherited, want string }{
    {root, "", filepath.Join(root, "node_modules")},
    {outside, "inherited", "inherited"},
  } {
    if scenario.directory == outside && shared.BannerFindNearestNodeModules(outside) != "" {
      continue // An install above the temporary directory answers for it.
    }
    t.Setenv("NODE_PATH", scenario.inherited)
    for _, name := range []string{"banner.config.cjs", "banner.config.ts"} {
      edge := edgeOf(func(command *exec.Cmd) ([]byte, error) {
        entries := []string{}
        for _, entry := range command.Env {
          if strings.HasPrefix(entry, "NODE_PATH=") {
            entries = append(entries, entry)
          }
        }
        if command.Args[0] != "node" || !reflect.DeepEqual(entries, []string{"NODE_PATH=" + scenario.want}) {
          t.Errorf("%s with NODE_PATH %q: program %q, %q, want %q", name, scenario.inherited, command.Args[0], entries, scenario.want)
        }
        return []byte(answer), nil
      })
      edge.LinkModules = func(string, string) error { return nil }
      if _, err := load(edge, filepath.Join(scenario.directory, name)); err != nil {
        t.Errorf("%s with NODE_PATH %q: %v", name, scenario.inherited, err)
      }
    }
  }

  // An account without the privilege for a symbolic link gets a junction.
  refused, unlinked := errors.New("privilege not held"), errors.New("no junction")
  for _, scenario := range []struct {
    goos              string
    symlink, junction error
    calls             []string
    want              string
  }{
    {"windows", nil, unlinked, []string{"symlink modules link"}, ""},
    {"windows", refused, nil, []string{"symlink modules link", "junction link modules"}, ""},
    {"windows", refused, unlinked, []string{"symlink modules link", "junction link modules"}, "@ttsc/banner: link config node_modules modules: privilege not held (junction fallback: no junction)"},
    {"linux", refused, nil, []string{"symlink modules link"}, "@ttsc/banner: link config node_modules modules: privilege not held"},
  } {
    calls := []string{}
    record := func(kind string, answer error) func(string, string) error {
      return func(first, second string) error {
        calls = append(calls, kind+" "+first+" "+second)
        return answer
      }
    }
    message := ""
    if err := bannerLinkNodeModules(scenario.goos, "modules", "link", record("symlink", scenario.symlink), record("junction", scenario.junction)); err != nil {
      message = err.Error()
      if !errors.Is(err, refused) {
        t.Errorf("%s lost the refusal: %v", scenario.goos, err)
      }
    }
    if message != scenario.want || !reflect.DeepEqual(calls, scenario.calls) {
      t.Errorf("%s: calls %q error %q, want %q and %q", scenario.goos, calls, message, scenario.calls, scenario.want)
    }
  }

  // The loader imports the config relative to its own directory. A specifier
  // without a leading dot would name a package.
  for directory, want := range map[string]string{
    root:                          "./banner.config.ts",
    filepath.Join(root, "nested"): "../banner.config.ts",
  } {
    if specifier, err := bannerRelativeImportSpecifier(directory, typed); err != nil || specifier != want {
      t.Errorf("import from %s: specifier=%q err=%v, want %q", directory, specifier, err, want)
    }
  }
  if _, err := bannerRelativeImportSpecifier("", typed); err == nil {
    t.Error("an import from a relative directory was accepted")
  }
}
