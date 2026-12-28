// typia plugin wiring for the website's playground wasm.
//
// Mirrors the project transform of typia's `cmd/ttsc-typia/transform.go`, but
// reframes it as a host.Plugin so the playground wasm can run typia's real
// transform inline. Its stdout and stderr belong to one invocation.
//
// As of typia 13.0.0-dev the native backend is AST-integrated: typia's
// per-file node transformer runs on a tsgo EmitContext. There is no
// text-splice RewriteSet / `CleanupTransformedText` step anymore.
//
// Public surface this delegates into (all live under
// `node_modules/typia/native/`):
//
//   - `adapter`   — plugin-option reader + `TransformOptions()`.
//   - `transform` — the per-file AST transformer factory.
//   - `core/context` — the `ITypiaContext_Extras` diagnostic sink.
package main

import (
  "encoding/json"
  "flag"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "regexp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/wasm/host"
  typiaadapter "github.com/samchon/typia/packages/typia/native/adapter"
  nativecontext "github.com/samchon/typia/packages/typia/native/core/context"
  nativetransform "github.com/samchon/typia/packages/typia/native/transform"
)

type typiaPlugin struct{}

func (typiaPlugin) Name() string { return "typia" }

// Run answers the one command the playground sends. The JavaScript preview is
// a build of the rewritten text, which the Worker requests from the base API.
func (typiaPlugin) Run(invocation *host.PluginInvocation) int {
  if invocation.Command != "" && invocation.Command != "transform" {
    fmt.Fprintf(invocation.Stderr, "typia: unknown command %q\n", invocation.Command)
    return 2
  }
  return runTypiaTransform(invocation.Files, invocation.Args, invocation.Stdout, invocation.Stderr)
}

// typiaTransformDiag mirrors `cmd/ttsc-typia/build.go::typiaTransformDiagnostic`
// for the playground. We can't import the upstream type because it lives in
// `package main`.
//
// Start and Length are the byte span of the reported node without its leading
// trivia. Line and Column are 1-based; Column counts bytes.
type typiaTransformDiag struct {
  File    string
  Start   *int
  Length  *int
  Line    int
  Column  int
  Code    string
  Message string
}

// newTypiaTransformDiag keeps what typia reported: file, span, code and message.
// typia measures a node from its full start, which includes the whitespace and
// comments before it, so the span moves to the node's first token.
func newTypiaTransformDiag(diag *nativecontext.ITypiaDiagnostic) typiaTransformDiag {
  out := typiaTransformDiag{Code: "typia", Message: "typia transform error"}
  if diag == nil {
    return out
  }
  if diag.Code != "" {
    out.Code = diag.Code
  }
  if diag.Message != "" {
    out.Message = diag.Message
  }
  if diag.File == nil {
    return out
  }
  out.File = filepath.ToSlash(string(diag.File.FileName()))
  if diag.Start == nil || *diag.Start < 0 {
    return out
  }
  start := shimscanner.SkipTrivia(diag.File.Text(), *diag.Start)
  out.Start = &start
  if diag.Length != nil {
    length := max(0, *diag.Start+*diag.Length-start)
    out.Length = &length
  }
  line, column := shimscanner.GetECMALineAndByteOffsetOfPosition(diag.File, start)
  out.Line = line + 1
  out.Column = column + 1
  return out
}

// buildTypiaTransform assembles the per-file AST transformer the way typia's
// CLI does: read the plugin options off tsconfig, turn them into transform
// options, and wire a diagnostic sink. The returned closure is a
// `driver.PluginTransform` that runs once per source file.
func buildTypiaTransform(prog *driver.Program, cwd, tsconfigPath string) (driver.PluginTransform, *[]typiaTransformDiag) {
  diags := &[]typiaTransformDiag{}
  pluginOptions := readTypiaPluginOptions(cwd, tsconfigPath)
  transformOptions := pluginOptions.TransformOptions()
  extras := nativecontext.ITypiaContext_Extras{
    AddDiagnostic: func(diag *nativecontext.ITypiaDiagnostic) int {
      *diags = append(*diags, newTypiaTransformDiag(diag))
      return len(*diags)
    },
  }
  transform := func(ec *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
    return nativetransform.Transform(prog, &transformOptions, extras, ec)(sf)
  }
  return transform, diags
}

// runTypiaTransform rewrites every source of the project to TypeScript.
func runTypiaTransform(files *host.ParsedFiles, args []string, stdout, stderr io.Writer) int {
  fs := flag.NewFlagSet("transform", flag.ContinueOnError)
  fs.SetOutput(stderr)
  tsconfigPath := fs.String("tsconfig", "tsconfig.json", "path to tsconfig.json")
  cwdOverride := fs.String("cwd", "", "override the working directory")
  output := fs.String("output", "ts", "transform output kind; only ts")
  _ = fs.String("plugins-json", "", "ordered ttsc plugin payload")
  if err := fs.Parse(args); err != nil {
    return 2
  }
  if *output != "ts" {
    fmt.Fprintf(stderr, "typia transform: unknown --output value %q\n", *output)
    return 2
  }
  // The result names files relative to the directory, so it must be absolute. An
  // empty one is the directory of the process.
  var prog *driver.Program
  var diags []driver.Diagnostic
  cwd, err := filepath.Abs(*cwdOverride)
  if err == nil {
    prog, diags, err = files.LoadProgram(cwd, *tsconfigPath, driver.LoadProgramOptions{
      ForceEmit: true,
    })
  }
  if err != nil {
    fmt.Fprintf(stderr, "typia transform: %v\n", err)
    return 2
  }
  if len(diags) > 0 {
    driver.WritePrettyDiagnostics(stderr, diags, cwd)
    return 2
  }
  defer prog.Close()

  typiaTransform, transformDiags := buildTypiaTransform(prog, cwd, *tsconfigPath)
  return runTypiaTransformProject(prog, cwd, typiaTransform, transformDiags, stdout, stderr)
}

// typiaCompilerDiag is a CompileDiagnostic whose code keeps its producer's form.
// A compiler code is a number and a typia code names the operation that failed.
// The outer Code field replaces the embedded one in the JSON object.
type typiaCompilerDiag struct {
  host.CompileDiagnostic
  Code any `json:"code"`
}

// runTypiaTransformProject walks every project source file and writes a JSON
// envelope keyed by cwd-relative path. Same shape the standalone `ttsc-typia`
// binary returns so the playground UI can consume either source.
//
// `diagnostics` holds the compiler's findings on the authored text and then
// typia's own. The caller builds the rewritten text, whose positions differ, so
// this Program is the only one that can place a finding on the user's source.
// The list is present even when it is empty: its absence tells the caller that a
// transform did not check the source. Only typia's findings fail the command,
// because a type error does not stop the rewrite.
func runTypiaTransformProject(
  prog *driver.Program,
  cwd string,
  typiaTransform driver.PluginTransform,
  transformDiags *[]typiaTransformDiag,
  stdout io.Writer,
  stderr io.Writer,
) int {
  type out struct {
    Diagnostics []typiaCompilerDiag `json:"diagnostics"`
    TypeScript  map[string]string   `json:"typescript"`
  }
  res := out{Diagnostics: []typiaCompilerDiag{}, TypeScript: map[string]string{}}
  // Check before the rewrite so the checker sees the parsed trees alone.
  for _, diag := range prog.Diagnostics() {
    found := host.NewCompileDiagnostic(diag)
    res.Diagnostics = append(res.Diagnostics, typiaCompilerDiag{
      CompileDiagnostic: found,
      Code:              found.Code,
    })
  }
  for _, sf := range prog.SourceFiles() {
    key := typiaSourceFileKey(cwd, filepath.ToSlash(string(sf.FileName())))
    if filepath.IsAbs(key) || key == ".." || strings.HasPrefix(key, "../") {
      continue
    }
    res.TypeScript[key] = transformFileToTypeScript(prog, typiaTransform, sf)
  }
  for _, diag := range *transformDiags {
    var file *string
    if diag.File != "" {
      file = &diag.File
    }
    res.Diagnostics = append(res.Diagnostics, typiaCompilerDiag{
      CompileDiagnostic: host.CompileDiagnostic{
        File:        file,
        Category:    "error",
        Start:       diag.Start,
        Length:      diag.Length,
        Line:        diag.Line,
        Character:   diag.Column,
        MessageText: diag.Message,
      },
      Code: diag.Code,
    })
  }
  if err := json.NewEncoder(stdout).Encode(res); err != nil {
    fmt.Fprintf(stderr, "typia transform: encode output: %v\n", err)
    return 3
  }
  if len(*transformDiags) > 0 {
    return 3
  }
  return 0
}

// transformFileToTypeScript runs typia's node transformer on one source file in
// a fresh EmitContext and prints the result as TypeScript. It deliberately skips
// the JS script transformers (type-erase, module-transform): the caller wants TS.
func transformFileToTypeScript(
  prog *driver.Program,
  typiaTransform driver.PluginTransform,
  sf *shimast.SourceFile,
) string {
  options := prog.TSProgram.Options()
  ec := shimprinter.NewEmitContext()
  result := sf
  if next := typiaTransform(ec, result); next != nil {
    result = next
  }
  shimast.SetParentInChildrenUnset(result.AsNode())
  writer := shimprinter.NewTextWriter(options.NewLine.GetNewLineCharacter(), 0)
  printer := shimprinter.NewPrinter(shimprinter.PrinterOptions{NewLine: options.NewLine}, shimprinter.PrintHandlers{}, ec)
  printer.Write(result.AsNode(), result, writer, nil)
  return writer.String()
}

func typiaSourceFileKey(cwd, file string) string {
  rel, err := filepath.Rel(cwd, filepath.FromSlash(file))
  if err != nil {
    return filepath.ToSlash(file)
  }
  return filepath.ToSlash(rel)
}

// readTypiaPluginOptions mirrors typia's CLI flag-reading helper: it scans
// tsconfig.json for the typia plugin entry and toggles per-feature options.
// Returns the zero value when the project doesn't list typia/lib/transform.
func readTypiaPluginOptions(cwd, tsconfigPath string) typiaadapter.PluginOptions {
  path := tsconfigPath
  if !filepath.IsAbs(path) {
    path = filepath.Join(cwd, path)
  }
  data, err := os.ReadFile(path)
  if err != nil {
    return typiaadapter.PluginOptions{}
  }
  text := string(data)
  if !regexp.MustCompile(`(?s)"transform"\s*:\s*"typia/lib/transform"`).MatchString(text) {
    return typiaadapter.PluginOptions{}
  }
  undefined := regexp.MustCompile(`(?s)"undefined"\s*:\s*true`).MatchString(text)
  return typiaadapter.PluginOptions{
    Functional: regexp.MustCompile(`(?s)"functional"\s*:\s*true`).MatchString(text),
    Numeric:    regexp.MustCompile(`(?s)"numeric"\s*:\s*true`).MatchString(text),
    Finite:     regexp.MustCompile(`(?s)"finite"\s*:\s*true`).MatchString(text),
    Undefined:  &undefined,
  }
}
