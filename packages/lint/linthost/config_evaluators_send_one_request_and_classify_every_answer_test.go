package linthost

import (
  "crypto/sha256"
  "encoding/hex"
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

  "github.com/samchon/ttsc/packages/ttsc/driver/configloader"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestConfigEvaluatorsSendOneRequestAndClassifyEveryAnswer verifies the whole
// contract between the host and the two processes that evaluate a lint config.
//
// Plain Node evaluates a JavaScript config and ttsx a typed one. Each gets one
// command and answers through one private file. A request that loses an argument
// or an answer that is taken for more than it says changes the rules of a
// project without a word.
//
//  1. Capture the command of each evaluator and require its executable, its
//     arguments, its input bytes, its environment and the files it names.
//     Require the bound of the wait for the streams of such a process.
//  2. Give each evaluator every class of answer, from a complete result to a
//     killed process that left one, and require the value, its options in their
//     authored order, or the exact failure with the inputs that a repair may
//     touch (samchon/ttsc#3898).
//  3. Break a module that a typed config imports and require both files from a
//     process that answered nothing, as ttsx does for a syntax error.
//  4. Require that the private directory is gone after each.
//
// The units of driver/configloader prove how the launcher, the compiler, the
// modules and the project of a typed config are found.
//
// @evidence contracts/testing.md#behavioral-verification Runs both production evaluators to the point where the process would start, and passes what they return for each answer.
// @evidence contracts/testing.md#independent-expectations Node's and ttsx's command lines, the literal result envelope of config_evaluation.cjs and the authored messages define the contract.
// @evidence contracts/testing.md#distinguishing-cases A script launcher contrasts with a native one. A status with a reason, one without, one beside a malformed reason, one beside a malformed record and one beside a complete result are separate, as are a missing, truncated, shapeless and unproven result and one that does not say what it asked the environment.
// @evidence contracts/testing.md#execution-ownership The process is a supplied function, so the case starts none. The programs these commands run are evaluated by test_lint_config_loaders_answer_through_their_private_file.
func TestConfigEvaluatorsSendOneRequestAndClassifyEveryAnswer(t *testing.T) {
  shedConfigToolEnvironment(t)
  t.Setenv("TTSC_NODE_BINARY", "pinned-node")
  t.Setenv("NODE_PATH", "inherited-modules")
  root := pathidentity.Real(t.TempDir())
  project := filepath.Join(root, "project")
  launcher := seedProjectTtsc(t, project)
  modules := filepath.Join(project, "node_modules")
  resolution := filepath.Join(root, "resolution")
  script, typed := filepath.Join(project, "lint.config.cjs"), filepath.Join(project, "lint.config.ts")
  writeFile(t, script, "module.exports = {};\n")
  writeFile(t, typed, "export default {};\n")
  writeFile(t, filepath.Join(resolution, "tsconfig.json"), "{}\n")

  type evaluator struct {
    location string
    label    string
    load     func(string, string, func(*exec.Cmd) error) (evaluatedConfigFile, error)
    // output finds the result file the command names.
    output func(*exec.Cmd) string
  }
  loaderOf := func(cmd *exec.Cmd) string { return cmd.Args[len(cmd.Args)-1] }
  evaluators := map[string]evaluator{
    "script": {script, "config file", loadScriptConfigEvaluationWithin, func(cmd *exec.Cmd) string {
      return cmd.Args[4]
    }},
    "typed": {typed, "TypeScript config file", loadTypeScriptConfigEvaluationWithin, func(cmd *exec.Cmd) string {
      return filepath.Join(filepath.Dir(loaderOf(cmd)), "result.json")
    }},
  }
  gone := func(name, directory string) {
    t.Helper()
    if _, err := os.Lstat(directory); directory == "" || !errors.Is(err, fs.ErrNotExist) {
      t.Errorf("%s: the private directory %q outlives the evaluation (%v)", name, directory, err)
    }
  }

  // The request. A failing process ends each run once its command is seen.
  stopped := errors.New("stopped")
  requested := func(name string, inspect func(*exec.Cmd)) {
    t.Helper()
    private := ""
    calls := 0
    evaluator := evaluators[name]
    _, err := evaluator.load(evaluator.location, resolution, func(cmd *exec.Cmd) error {
      calls++
      private = filepath.Dir(evaluator.output(cmd))
      if cmd.Dir != "" || cmd.Stdout != io.Discard || cmd.Stderr != os.Stderr {
        t.Errorf("%s runs in %q with stdout %v and stderr %v", name, cmd.Dir, cmd.Stdout, cmd.Stderr)
      }
      if info, err := os.Stat(private); err != nil || !info.IsDir() {
        t.Errorf("%s has no private directory: %v", name, err)
      }
      inspect(cmd)
      return stopped
    })
    if calls != 1 || !errors.Is(err, stopped) {
      t.Errorf("%s started %d processes and returned %v", name, calls, err)
    }
    gone(name, private)
  }
  requested("script", func(cmd *exec.Cmd) {
    want := []string{"pinned-node", "--input-type=commonjs", "-", script, cmd.Args[4], resolution}
    if !slices.Equal(cmd.Args, want) || !filepath.IsAbs(cmd.Args[4]) {
      t.Errorf("the script evaluator runs %q, want %q", cmd.Args, want)
    }
    if cmd.Env != nil {
      t.Errorf("the script evaluator changes the environment")
    }
    if program, err := io.ReadAll(cmd.Stdin); err != nil || string(program) != scriptConfigLoaderSource() {
      t.Errorf("the script evaluator reads another program (%v)", err)
    }
  })
  typedRequest := func(prefix ...string) func(*exec.Cmd) {
    return func(cmd *exec.Cmd) {
      loader := loaderOf(cmd)
      directory := filepath.Dir(loader)
      want := append(slices.Clone(prefix),
        "--project", filepath.Join(directory, "tsconfig.json"),
        "--cwd", directory,
        "--cache-dir", filepath.Join(directory, "cache"),
        "--no-plugins",
        "--binary", "pinned-tsgo",
        filepath.Join(directory, "loader.mts"),
      )
      if !slices.Equal(cmd.Args, want) {
        t.Errorf("the typed evaluator runs %q, want %q", cmd.Args, want)
      }
      if cmd.Stdin != nil {
        t.Errorf("the typed evaluator gets an input")
      }
      searched := "NODE_PATH=" + modules + string(os.PathListSeparator) + "inherited-modules"
      if !slices.Contains(cmd.Env, searched) || slices.Contains(cmd.Env, "NODE_PATH=inherited-modules") {
        t.Errorf("the typed evaluator does not get %s", searched)
      }
      literal := func(value string) string {
        body, err := json.Marshal(value)
        if err != nil {
          t.Fatal(err)
        }
        return string(body)
      }
      for name, want := range map[string]string{
        "loader.mts": typeScriptConfigLoaderSource(
          literal(fileURL(typed)),
          literal(filepath.Join(directory, "result.json")),
          literal(resolution),
        ),
        // The checks are those of v0.41.2: a type error stops the run.
        "tsconfig.json": configloader.Project(loader, typed, directory, map[string]any{
          "allowJs": true, "checkJs": false, "noImplicitAny": false, "strict": false,
        }),
      } {
        if body, err := os.ReadFile(filepath.Join(directory, name)); err != nil || string(body) != want {
          t.Errorf("the typed evaluator is given another %s (%v)", name, err)
        }
      }
      if _, err := os.Stat(filepath.Join(directory, "node_modules", "ttsc", "package.json")); err != nil {
        t.Errorf("the typed evaluator does not see the project's modules: %v", err)
      }
    }
  }
  t.Setenv("TTSC_TSGO_BINARY", "pinned-tsgo")
  requested("typed", typedRequest("pinned-node", launcher))
  t.Setenv("TTSC_NODE_BINARY", "")
  requested("typed", typedRequest("node", launcher))
  requested("script", func(cmd *exec.Cmd) {
    if cmd.Args[0] != "node" {
      t.Errorf("without a pinned Node the script evaluator runs %q", cmd.Args)
    }
  })
  t.Setenv("TTSC_TTSX_BINARY", "native-ttsx")
  requested("typed", typedRequest("native-ttsx"))

  // A daemon that a config starts can hold the streams of its process open. The
  // error of the command keeps os/exec from starting anything.
  unstarted := &exec.Cmd{Path: "absent", Err: stopped}
  if err := processConfigEvaluations.run(unstarted); !errors.Is(err, stopped) {
    t.Errorf("a program that cannot start returned %v", err)
  }
  if unstarted.WaitDelay != time.Second {
    t.Errorf("a config's process that has ended is waited for %v, want one second", unstarted.WaitDelay)
  }

  // The answers.
  digest := func(location string) string {
    body, err := os.ReadFile(location)
    if err != nil {
      t.Fatal(err)
    }
    sum := sha256.Sum256(body)
    return hex.EncodeToString(sum[:])
  }
  // The first matching pattern wins, and a sorted object puts "foo" first.
  const ordered = `{"patterns":{"foo$":"first","foo":"second"}}`
  envelope := func(location string, edit func(map[string]any)) string {
    dependency := map[string]any{
      "digest":         digest(location),
      "identityStable": true,
      "kind":           "file",
      "path":           location,
      "realpath":       location,
      "scope":          "watch",
    }
    directory := map[string]any{
      "digest":         strings.Repeat("0", 64),
      "entries":        map[string]string{"lint.config.js": strings.Repeat("1", 64)},
      "identityStable": true,
      "kind":           "directory",
      "path":           project,
      "realpath":       project,
      "scope":          "watch",
    }
    if edit != nil {
      edit(dependency)
    }
    body, err := json.Marshal(map[string]any{
      "dependencies": []any{dependency, directory},
      "environment":  map[string]any{"reads": []string{}},
      "value": map[string]any{"rules": map[string]any{
        "no-var":                 "error",
        "unicorn/string-content": []any{"error", json.RawMessage(ordered)},
      }},
    })
    if err != nil {
      t.Fatal(err)
    }
    return string(body)
  }
  asking := func(environment string) func(string) string {
    return func(location string) string {
      return strings.Replace(envelope(location, nil), `"environment":{"reads":[]}`, `"environment":`+environment, 1)
    }
  }
  failed := func(envelope string) string {
    return strings.Replace(envelope, `"value":`, `"__ttscLoaderError":"not ready","value":`, 1)
  }
  status := errors.New("exit status 7")
  const absent = "\x00"
  for _, answer := range []struct {
    name string
    // body is the result file, and "location" in it stands for the config.
    body   func(location string) string
    status error
    // want is the failure after "@ttsc/lint: ", or empty for success.
    want string
    // recorded tells that a failure still names the two inputs of envelope.
    recorded bool
  }{
    {name: "a complete result", body: func(location string) string { return envelope(location, nil) }},
    {
      name:   "a failure with its reason",
      body:   func(string) string { return `{"__ttscLoaderError":" extends cycle detected \n"}` },
      status: status,
      want:   "load LABEL LOCATION: extends cycle detected",
    },
    {
      name:     "a failure with its reason and what it read",
      body:     func(location string) string { return failed(envelope(location, nil)) },
      status:   status,
      want:     "load LABEL LOCATION: not ready",
      recorded: true,
    },
    {
      name: "a failure with its reason and a malformed record",
      body: func(location string) string {
        return failed(envelope(location, func(dependency map[string]any) { dependency["path"] = "lint.config.ts" }))
      },
      status: status,
      want:   "load LABEL LOCATION: not ready",
    },
    {
      name:   "a failure with its reason and a record of another shape",
      body:   func(string) string { return `{"__ttscLoaderError":"not ready","dependencies":7}` },
      status: status,
      want:   "load LABEL LOCATION: not ready",
    },
    {
      name:   "a failure without a file",
      body:   func(string) string { return absent },
      status: status,
      want:   "load LABEL LOCATION: exit status 7",
    },
    {
      name:   "a failure that names no reason",
      body:   func(string) string { return `{"__ttscLoaderError":7}` },
      status: status,
      want:   "load LABEL LOCATION: exit status 7",
    },
    {
      name:   "a failure while its reason was written",
      body:   func(string) string { return `{"__ttscLoaderErr` },
      status: status,
      want:   "load LABEL LOCATION: exit status 7",
    },
    {
      name:     "a failure after a complete result",
      body:     func(location string) string { return envelope(location, nil) },
      status:   status,
      want:     "load LABEL LOCATION: exit status 7",
      recorded: true,
    },
    {name: "no file", body: func(string) string { return absent }, want: "read LABEL LOCATION result: "},
    {name: "an empty file", body: func(string) string { return "" }, want: "parse LABEL LOCATION output: "},
    {
      name: "a truncated result",
      body: func(location string) string {
        body := envelope(location, nil)
        return body[:len(body)-1]
      },
      want: "parse LABEL LOCATION output: ",
    },
    {
      name: "a number no host reads",
      body: func(string) string { return `{"dependencies":[],"value":{"rules":{"no-var":1e999}}}` },
      want: "parse LABEL LOCATION output: ",
    },
    {
      name: "no value",
      body: func(string) string { return `{"dependencies":[]}` },
      want: "config file LOCATION must export an ITtscLintConfig object",
    },
    {
      name: "a value that is no config",
      body: func(string) string { return `{"dependencies":[],"value":[{}]}` },
      want: "config file LOCATION must export an ITtscLintConfig object",
    },
    {
      name: "a value that is no config beside what it read",
      body: func(location string) string {
        return strings.Replace(envelope(location, nil), `"value":{`, `"value":[],"other":{`, 1)
      },
      want:     "config file LOCATION must export an ITtscLintConfig object",
      recorded: true,
    },
    {
      name: "no proof",
      body: func(string) string { return `{"dependencies":[],"value":{}}` },
      want: "LABEL LOCATION returned malformed dependency fingerprints",
    },
    {
      name: "a relative proof",
      body: func(location string) string {
        return envelope(location, func(dependency map[string]any) { dependency["path"] = "lint.config.ts" })
      },
      want: "LABEL LOCATION returned malformed dependency fingerprints",
    },
    {
      name: "a proof of an unknown kind",
      body: func(location string) string {
        return envelope(location, func(dependency map[string]any) { dependency["kind"] = "socket" })
      },
      want: "LABEL LOCATION returned malformed dependency fingerprints",
    },
    {
      name: "a proof with a short digest",
      body: func(location string) string {
        return envelope(location, func(dependency map[string]any) { dependency["digest"] = "abcd" })
      },
      want: "LABEL LOCATION returned malformed dependency fingerprints",
    },
    {name: "no environment", body: asking("null"), want: "LABEL LOCATION returned a malformed environment record", recorded: true},
    {name: "an environment without reads", body: asking(`{}`), want: "LABEL LOCATION returned a malformed environment record", recorded: true},
    {name: "a read of no name", body: asking(`{"reads":[""]}`), want: "LABEL LOCATION returned a malformed environment record", recorded: true},
    {name: "a listing without a pattern", body: asking(`{"reads":[],"listing":{"values":true}}`), want: "LABEL LOCATION returned a malformed environment record", recorded: true},
    {name: "a listing with a broken pattern", body: asking(`{"reads":[],"listing":{"values":true,"unlisted":"("}}`), want: "LABEL LOCATION returned a malformed environment record", recorded: true},
    {name: "a listing", body: asking(`{"reads":["CI"],"listing":{"values":true,"unlisted":"^PWD$"}}`)},
  } {
    for name, evaluator := range evaluators {
      name = name + " evaluator, " + answer.name
      private := ""
      evaluated, err := evaluator.load(evaluator.location, resolution, func(cmd *exec.Cmd) error {
        output := evaluator.output(cmd)
        private = filepath.Dir(output)
        if body := answer.body(evaluator.location); body != absent {
          if err := os.WriteFile(output, []byte(body), 0o600); err != nil {
            t.Fatal(err)
          }
        }
        return answer.status
      })
      gone(name, private)
      if answer.want != "" {
        want := "@ttsc/lint: " + strings.NewReplacer("LABEL", evaluator.label, "LOCATION", evaluator.location).Replace(answer.want)
        if err == nil || !strings.HasPrefix(err.Error(), want) || (!strings.HasSuffix(want, ": ") && err.Error() != want) {
          t.Errorf("%s: failure %v, want %s", name, err, want)
        }
        if evaluated.value != nil {
          t.Errorf("%s: a failure still returned %v", name, evaluated.value)
        }
        // What a repair may touch. A typed config that left no record is watched
        // by the files of its project, and those prove nothing.
        var watched []string
        if answer.recorded || evaluator.location == typed {
          watched = []string{evaluator.location}
        }
        proven, proofs := 0, 0
        if answer.recorded {
          proven = 2
        }
        for _, dependency := range evaluated.dependencyDigests {
          if dependency.Digest != "" {
            proofs++
          }
        }
        if !slices.Equal(evaluated.dependencies, watched) || proofs != proven {
          t.Errorf("%s: watches %q with %d proofs, want %q with %d", name, evaluated.dependencies, proofs, watched, proven)
        }
        continue
      }
      if err != nil {
        t.Errorf("%s: %v", name, err)
        continue
      }
      value, _ := evaluated.value.(map[string]any)
      rules, _ := value["rules"].(map[string]any)
      if rules["no-var"] != "error" || len(evaluated.dependencyDigests) != 2 {
        t.Errorf("%s: value %v", name, evaluated.value)
      }
      if _, options, err := parseRuleEntry(rules["unicorn/string-content"]); err != nil || string(options) != ordered {
        t.Errorf("%s: options %s (%v), want %s", name, options, err, ordered)
      }
      if !slices.Equal(evaluated.dependencies, []string{evaluator.location}) ||
        !slices.Equal(evaluated.dependencyDirectories, []string{project}) ||
        !reflect.DeepEqual(evaluated.dependencyEntries, map[string][]string{project: {"lint.config.js"}}) {
        t.Errorf("%s: watches %v, %v and %v", name, evaluated.dependencies, evaluated.dependencyDirectories, evaluated.dependencyEntries)
      }
    }
  }

  // A package and a declaration are no part of the watched graph.
  broken, declared := filepath.Join(project, "rules.ts"), filepath.Join(project, "declared.d.ts")
  writeFile(t, typed, "import rules from \"./rules\";\nimport \"./declared\";\nimport \"installed\";\nexport default { rules };\n")
  writeFile(t, broken, "export default {;\n")
  writeFile(t, declared, "export {};\n")
  writeFile(t, filepath.Join(modules, "installed", "package.json"), `{"name":"installed","types":"index.ts"}`)
  writeFile(t, filepath.Join(modules, "installed", "index.ts"), "export {};\n")
  private := ""
  evaluated, err := loadTypeScriptConfigEvaluationWithin(typed, resolution, func(cmd *exec.Cmd) error {
    private = filepath.Dir(loaderOf(cmd))
    return status
  })
  gone("a syntax error", private)
  if !errors.Is(err, status) || !slices.Equal(evaluated.dependencies, []string{typed, broken}) || len(evaluated.dependencyDirectories) != 0 {
    t.Errorf("a syntax error returned %v and watches %q, want %q", err, evaluated.dependencies, []string{typed, broken})
  }
}
