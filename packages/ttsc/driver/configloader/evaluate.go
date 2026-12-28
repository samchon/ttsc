package configloader

import (
  "bytes"
  "context"
  _ "embed"
  "encoding/json"
  "errors"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
  "github.com/samchon/ttsc/packages/ttsc/driver/resolutioninputs"
)

// program is the CommonJS source that evaluates a config in its process.
//
//go:embed config_evaluation.cjs
var program string

// Loader evaluates the config files of one plugin and keeps the values of
// executable ones. A plugin holds one Loader for its whole process, by pointer.
//
// @evidence contracts/common.md#principled-implementation What differs between plugins is given as data, so every plugin runs a config the same way.
// @evidence contracts/common.md#clear-and-simple-design A name, a reader and the checks describe a plugin. Everything else belongs to this package.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The loader knows no plugin and no shape of a config.
// @evidence contracts/common.md#meaningful-documentation The comments state the lifetime of a loader and what each field decides.
// @evidenceExclude contracts/portability.md#os-neutral-implementation A type declaration asks nothing of the system.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidence contracts/performance.md#reuse-equivalent-work The store spares a process while the inputs of a config stand.
// @evidence contracts/performance.md#bound-retention-and-release-resources The store holds one value for each config and place.
type Loader struct {
  // Plugin is the name below `@ttsc/`. It begins every error and names the
  // folder of a typed config's loader.
  Plugin string
  // Reader is the source of a CommonJS module. The function it exports turns
  // what a config exports into the plain value, or throws the reason against it.
  Reader string
  // Checks holds the compiler options by which a typed config is judged. An
  // option that it lacks has the default of the compiler.
  Checks map[string]any

  evaluations configevaluations.Store
}

// edge is what a load does outside the memory of this process. A unit test
// brings its own, so it sees the whole request and gives every answer without a
// process.
type edge struct {
  // createFolder creates the private folder of a typed config's loader.
  createFolder func(config string) (string, error)
  // linkModules links the packages above source into folder.
  linkModules func(folder, source string) error
  // run runs a command to its end and returns its standard output.
  run func(command *exec.Cmd) ([]byte, error)
  // writeFile writes one file of a loader folder.
  writeFile func(path string, body []byte, mode os.FileMode) error
}

func (l *Loader) native() edge {
  return edge{
    createFolder: func(config string) (string, error) {
      return configloaderscratch.CreateLoaderTempDir(config, os.TempDir(), os.Getenv("TTSC_NATIVE_PLUGIN_RECORD_ROOT"), "ttsc-"+l.Plugin+"-config-")
    },
    linkModules: LinkModules,
    run:         childprocess.Output,
    writeFile:   os.WriteFile,
  }
}

// Load returns the value of config with the inputs that its evaluation read. An
// error comes with the inputs that led to it, since a host waits for one of them
// to change. An evaluation that is not complete tells that they are unknown.
//
// JSON is parsed here. Node.js runs `.js`, `.cjs` and `.mjs`, and ttsx compiles
// and runs `.ts`, `.cts` and `.mts` with the launcher and the compiler of the
// config or of the project at root. Either process starts only when no kept value
// is current. What it prints as an error reaches the user while it runs.
//
// @evidence contracts/common.md#principled-implementation The process reports what it read, and only its own answer counts as a value.
// @evidence contracts/common.md#clear-and-simple-design The extension decides the way, and every way ends in one kind of answer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An answer without observations is refused instead of passing for one without inputs.
// @evidence contracts/common.md#meaningful-documentation The comment states each format, what an error carries and when a process starts.
// @evidence contracts/portability.md#os-neutral-implementation The program goes through the standard input, because Windows limits a command line to about 32 KiB.
// @evidence contracts/performance.md#efficient-algorithms JSON needs no process, and any other config needs one.
// @evidence contracts/performance.md#reuse-equivalent-work The store of the loader answers while the inputs stand.
// @evidence contracts/performance.md#bound-retention-and-release-resources The folder of a typed config is removed on every return.
func (l *Loader) Load(config, root string) (configevaluations.Evaluation, error) {
  return l.load(l.native(), config, root)
}

func (l *Loader) load(outside edge, config, root string) (configevaluations.Evaluation, error) {
  evaluation, err := l.evaluate(outside, config, root)
  if err != nil {
    err = fmt.Errorf("@ttsc/%s: %w", l.Plugin, err)
  }
  return evaluation, err
}

func (l *Loader) evaluate(outside edge, config, root string) (configevaluations.Evaluation, error) {
  extension := strings.ToLower(filepath.Ext(config))
  switch extension {
  case ".json":
    body, observed, err := configevaluations.ReadConfigFile(config)
    if err != nil {
      return observed, fmt.Errorf("read config file %s: %w", config, err)
    }
    // An editor of Windows can begin the file with a byte order mark.
    if err := json.Unmarshal(packagemanifest.Text(body), &observed.Value); err != nil {
      return observed, fmt.Errorf("parse config file %s: %w", config, err)
    }
    return observed, nil
  case ".js", ".cjs", ".mjs":
    return l.evaluations.Evaluate(config, root, func() (configevaluations.Evaluation, error) {
      output, err := outside.run(l.scriptCommand(config))
      return settle("config file", config, output, err)
    })
  case ".ts", ".cts", ".mts":
    return l.evaluations.Evaluate(config, root, func() (configevaluations.Evaluation, error) {
      return l.evaluateTyped(outside, config, root)
    })
  }
  // The name alone decides this, and nothing was read.
  return configevaluations.Evaluation{Complete: true}, fmt.Errorf("unsupported config file extension %q for %s", extension, config)
}

// scriptCommand returns the Node.js process that evaluates a JavaScript config.
//
// The dash that names the standard input leaves process.argv before the config
// runs, so the config is the first argument.
func (l *Loader) scriptCommand(config string) *exec.Cmd {
  command := exec.Command(childprocess.NodeBinary(), "--input-type=commonjs", "-", config)
  command.Stdin = strings.NewReader(
    "process.argv.splice(1, 1);\n" + resolutioninputs.ModuleExpression(program) + ".runScriptConfigLoader(\n" +
      resolutioninputs.CommonJSExpression() + ",\nprocess,\n" +
      resolutioninputs.ModuleExpression(l.Reader) + ",\n);\n",
  )
  command.Env = Environment(config)
  command.Stderr = os.Stderr
  return command
}

// evaluateTyped runs a TypeScript config by a loader in a folder of its own.
func (l *Loader) evaluateTyped(outside edge, config, root string) (configevaluations.Evaluation, error) {
  if !filepath.IsAbs(config) {
    return configevaluations.Evaluation{}, fmt.Errorf("resolve relative config import %s: expected an absolute config path", config)
  }
  folder, err := outside.createFolder(config)
  if err != nil {
    return configevaluations.Evaluation{}, fmt.Errorf("create config loader tempdir: %w", err)
  }
  defer os.RemoveAll(folder)
  if err := outside.linkModules(folder, filepath.Dir(config)); err != nil {
    return configevaluations.Evaluation{}, err
  }
  loader, project, err := l.writeLoader(outside, folder, config)
  if err != nil {
    return configevaluations.Evaluation{}, err
  }
  output, err := outside.run(typedCommand(folder, loader, project, config, root))
  return settle("TypeScript config file", config, output, err)
}

// typedCommand returns the ttsx process that runs a written loader. The plugins
// of the project have no part in its config. The process starts in the folder of
// the loader and cannot find the compiler of the project, so it is named.
func typedCommand(folder, loader, project, config, root string) *exec.Cmd {
  args := []string{
    "--project", project,
    "--cwd", folder,
    "--cache-dir", filepath.Join(folder, "cache"),
    "--no-plugins",
  }
  anchors := Anchors(config, root)
  if compiler := Compiler(anchors); compiler != "" {
    args = append(args, "--binary", compiler)
  }
  command := Command(context.Background(), anchors, append(args, loader)...)
  command.Env = Environment(config)
  command.Stderr = os.Stderr
  return command
}

// writeLoader writes the loader of a typed config with its modules and its
// project, and returns the paths of the loader and of the project.
//
// The modules are required before a resolution is observed, so they are no input
// of the config. The loader awaits nothing at its top level: its project gets the
// format of the config, and TS1378 refuses such an await for CommonJS. It is not
// checked, since a config need not have the types of Node.
func (l *Loader) writeLoader(outside edge, folder, config string) (loader, project string, err error) {
  specifier, err := importSpecifier(folder, config)
  if err != nil {
    return "", "", err
  }
  loader, project = filepath.Join(folder, "loader.mts"), filepath.Join(folder, "tsconfig.json")
  recorder := filepath.Join(folder, "ttsc-resolution-inputs.cjs")
  evaluation := filepath.Join(folder, "ttsc-config-evaluation.cjs")
  reader := filepath.Join(folder, "ttsc-config-reader.cjs")
  source := fmt.Sprintf(`// @ts-nocheck
import { createRequire } from "node:module";

const load = (file) => createRequire(file)(file);
load(%s).runConfigLoader(
  load(%s),
  process,
  load(%s),
  () => import(%s),
);
`, literal(evaluation), literal(recorder), literal(reader), literal(specifier))
  for _, file := range []struct{ path, text string }{
    {recorder, resolutioninputs.Recorder},
    {evaluation, program},
    {reader, l.Reader},
    {loader, source},
  } {
    if err := outside.writeFile(file.path, []byte(file.text), 0o644); err != nil {
      return "", "", fmt.Errorf("write config loader: %w", err)
    }
  }
  if err := outside.writeFile(project, []byte(Project(loader, config, folder, l.Checks)), 0o644); err != nil {
    return "", "", fmt.Errorf("write config loader tsconfig: %w", err)
  }
  return loader, project, nil
}

// literal returns text as a string literal of JavaScript.
func literal(text string) string {
  // A string always has a JSON form.
  encoded, _ := json.Marshal(text)
  return string(encoded)
}

// importSpecifier returns the name by which a module in folder imports config.
// Without a dot at its start the name would stand for a package.
func importSpecifier(folder, config string) (string, error) {
  relative, err := filepath.Rel(folder, config)
  if err != nil {
    return "", fmt.Errorf("resolve relative config import %s: %w", config, err)
  }
  relative = filepath.ToSlash(relative)
  if !strings.HasPrefix(relative, "../") {
    relative = "./" + relative
  }
  return relative, nil
}

// settle turns the end of a process into the evaluation of config. kind names
// the format in an error.
//
// The answer is the last line of output, since a process that the config started
// may have printed the lines before it (#2931). A reason that the program gave
// goes before the bare exit status.
func settle(kind, config string, output []byte, failure error) (configevaluations.Evaluation, error) {
  output = output[bytes.LastIndexByte(output, '\n')+1:]
  evaluation, err := decode(output)
  if failure != nil {
    if reason := Failure(output); reason != "" {
      return evaluation, fmt.Errorf("load %s %s: %s", kind, config, reason)
    }
    return evaluation, fmt.Errorf("load %s %s: %w", kind, config, failure)
  }
  if err != nil {
    return evaluation, fmt.Errorf("parse %s %s output: %w", kind, config, err)
  }
  return evaluation, nil
}

// decode reads an answer of the program: a value with its observations, or a
// reason with those that it has. A value alone would pass for one without inputs,
// so it is refused.
func decode(output []byte) (configevaluations.Evaluation, error) {
  var answer struct {
    Complete  *bool              `json:"complete"`
    Error     string             `json:"__ttscLoaderError"`
    Hashes    map[string]*string `json:"hashes"`
    Inputs    []string           `json:"inputs"`
    Realpaths map[string]*string `json:"realpaths"`
    Value     json.RawMessage    `json:"value"`
  }
  if err := json.Unmarshal(output, &answer); err != nil {
    return configevaluations.Evaluation{}, err
  }
  observed := configevaluations.Evaluation{}
  if answer.Complete != nil && answer.Inputs != nil && answer.Hashes != nil && answer.Realpaths != nil {
    observed = configevaluations.Evaluation{Complete: *answer.Complete, Hashes: answer.Hashes, Inputs: answer.Inputs, Realpaths: answer.Realpaths}
  }
  if answer.Error != "" {
    return observed, errors.New(answer.Error)
  }
  if len(answer.Value) == 0 || observed.Inputs == nil {
    return configevaluations.Evaluation{}, errors.New("config loader must return a value with dependency observations")
  }
  if err := json.Unmarshal(answer.Value, &observed.Value); err != nil {
    return configevaluations.Evaluation{}, err
  }
  return observed, nil
}

// Reporter receives what a load read. The context of a plugin is one, so a
// plugin hands it over whole and leaves out no kind of report.
//
// @evidence contracts/common.md#principled-implementation A digest, a physical path and an unknown observation are separate reports, as the host judges them apart.
// @evidence contracts/common.md#clear-and-simple-design One value stands for four functions that a caller could exchange.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No report is optional.
// @evidence contracts/common.md#meaningful-documentation The comment states who implements it and why it is one value.
// @evidenceExclude contracts/portability.md#os-neutral-implementation An interface asks nothing of the system.
// @evidenceExclude contracts/performance.md#efficient-algorithms An interface chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work An interface computes nothing.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources An interface holds nothing.
type Reporter interface {
  // ReportHostInput takes the path of one input. Alone it declines a reuse.
  //
  // @evidence contracts/common.md#principled-implementation Every input is named once, with or without a proof.
  // @evidence contracts/common.md#clear-and-simple-design The path is the key under which the two proofs are reported.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts An input whose proof is unknown is named all the same.
  // @evidence contracts/common.md#meaningful-documentation The comment states what the path alone means.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The path passes through as it was observed.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method is a signature without a body.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work The method is a signature without a body.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The receiver decides what it keeps.
  ReportHostInput(file string)
  // ReportHostInputHash takes the digest of an input, or nil for an absent file.
  //
  // @evidence contracts/common.md#principled-implementation The digest is that of the text which the evaluation read.
  // @evidence contracts/common.md#clear-and-simple-design One pointer tells a digest from an absent file.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown digest has no report, so it does not pass for an absent file.
  // @evidence contracts/common.md#meaningful-documentation The comment states the meaning of nil.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The path passes through as it was observed.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method is a signature without a body.
  // @evidence contracts/performance.md#reuse-equivalent-work A host with the digest compares the file instead of running the config again.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The receiver decides what it keeps.
  ReportHostInputHash(file string, hash *string)
  // ReportHostInputRealpath takes the physical path of an input, or nil for an
  // absent file.
  //
  // @evidence contracts/common.md#principled-implementation A link can move while the text at its end stays, so the place is a proof of its own.
  // @evidence contracts/common.md#clear-and-simple-design It has the form of the digest and needs no second rule.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown place has no report, so it does not pass for an absent file.
  // @evidence contracts/common.md#meaningful-documentation The comment states the meaning of nil.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Both paths pass through as they were observed.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method is a signature without a body.
  // @evidence contracts/performance.md#reuse-equivalent-work A host with the place can keep a config behind a link that did not move.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The receiver decides what it keeps.
  ReportHostInputRealpath(file string, realpath *string)
  // ReportObservationIncomplete tells that the evaluation read more than the
  // reported inputs, so nothing may be reused for them.
  //
  // @evidence contracts/common.md#principled-implementation A list that can lack an input is told apart from a complete one.
  // @evidence contracts/common.md#clear-and-simple-design The call has no argument, since it concerns the evaluation as a whole.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The gap is reported and not hidden behind the inputs that are known.
  // @evidence contracts/common.md#meaningful-documentation The comment states what the receiver may conclude.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The method takes no path.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method is a signature without a body.
  // @evidence contracts/performance.md#reuse-equivalent-work It withdraws a reuse that nothing proves.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The receiver decides what it keeps.
  ReportObservationIncomplete()
}

// Report hands every input of evaluation to reporter. An input without a proof
// goes by its path alone, which declines its reuse.
//
// @evidence contracts/common.md#principled-implementation Each input is reported with exactly the proofs that the evaluation holds.
// @evidence contracts/common.md#clear-and-simple-design One pass serves a value and a failure alike.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A missing proof is not reported as an absent file.
// @evidence contracts/common.md#meaningful-documentation The comment states what a report without a proof means.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Paths pass through as they were observed.
// @evidence contracts/performance.md#efficient-algorithms Two map accesses for each input.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A host asks for the reports of each of its Programs.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept here.
func Report(evaluation configevaluations.Evaluation, reporter Reporter) {
  for _, input := range evaluation.Inputs {
    reporter.ReportHostInput(input)
    if hash, ok := evaluation.Hashes[input]; ok {
      reporter.ReportHostInputHash(input, hash)
    }
    if realpath, ok := evaluation.Realpaths[input]; ok {
      reporter.ReportHostInputRealpath(input, realpath)
    }
  }
  if !evaluation.Complete {
    reporter.ReportObservationIncomplete()
  }
}
