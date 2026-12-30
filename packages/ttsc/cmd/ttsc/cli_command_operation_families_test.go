package main

import (
  "encoding/json"
  "fmt"
  "github.com/samchon/ttsc/packages/ttsc/driver"
  "io/fs"
  "os"
  "path/filepath"
  "regexp"
  "slices"
  "strings"
  "testing"
)

// apiTransformGraph mirrors the graph section of the api-transform envelope.
//
// Private wire decoders retain native common grounds rather than unsupported
// exported-host Evidence annotations. These data carriers do not choose a
// processing algorithm, coordinate reusable work, own a lease lifecycle or
// access a native filesystem/process; their consumers own those decisions.
// Common: Principled implementation: Independently decodes adjacency lists, global-scope files and config ancestry under the literal edges/globals/configs wire names.
// Common: Clear and simple design: One map and two slices retain the three distinct graph relationships tested by literal membership assertions.
// Common: Prohibited implementation shortcuts: No adjacency or config expectation is generated here; the named observer compares actual decoded relationships with authored fixture relationships.
// Common: Meaningful documentation: Native prose names the graph fields and focused test ownership rather than asserting unobserved graph completeness.
type apiTransformGraph struct {
  Edges   map[string][]string `json:"edges"`
  Globals []string            `json:"globals"`
  Configs []string            `json:"configs"`
}

// apiTransformResultWithGraph independently decodes the observed graph wire fields.
//
// Private wire decoders retain native common grounds rather than unsupported
// exported-host Evidence annotations. These data carriers do not choose a
// processing algorithm, coordinate reusable work, own a lease lifecycle or
// access a native filesystem/process; their consumers own those decisions.
// Common: Principled implementation: Independently decodes source text and a nullable graph pointer so absent/null graph fails before its original relationship assertions.
// Common: Clear and simple design: The graph pointer preserves the absent-section distinction while the text map retains its separate envelope field.
// Common: Prohibited implementation shortcuts: The decoder does not synthesize a missing graph, hide nil state or infer expected edges from actual output.
// Common: Meaningful documentation: Native prose explains nullable graph and focused envelope decoding; it does not claim observation of all response metadata.
type apiTransformResultWithGraph struct {
  TypeScript map[string]string  `json:"typescript"`
  Graph      *apiTransformGraph `json:"graph"`
}

// TestCLICommandOperationFamilies verifies what each verb and alias of the
// native command answers and writes for a project on disk.
//
// Every case hands its arguments to the dispatcher of the command. A test that
// loads the Program itself keeps passing when a verb no longer does.
//
//  1. Give each case its own copy of a project.
//  2. Run the command with the arguments a caller writes.
//  3. Compare the status, the streams, the decoded answer and the files on disk.
//
// @evidence contracts/testing.md#behavioral-verification Exit status, streams, JSON sources, outputs and graph, diagnostics and files on disk are observed through the dispatcher.
// @evidence contracts/testing.md#independent-expectations Literal argv, authored fixture bytes, JSON keys, source and export syntax, diagnostics and absence checks are written apart from the output.
// @evidence contracts/testing.md#distinguishing-cases Help, version, project and check aliases, a missing operand, an unknown command, semantic, syntax, unused and declaration failures beside an accepted unused type parameter, an implicit cwd and a key outside the project are named cases.
// @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned directories. Each command closes its Program before it returns, and no process starts.
func TestCLICommandOperationFamilies(t *testing.T) {
  // The shared source keeps a parent of its own, because one config writes there.
  materializeShared := func(t *testing.T) string {
    t.Helper()
    root := filepath.Join(t.TempDir(), "project")
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "shared-value-one", "project"), root)
    return root
  }
  t.Run("TestCLIAPICompileAndTransform", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestCLIAPICompileAndTransform"), root)
    observeTestCLIAPICompileAndTransform(t, root, runCLIContractCommand)
  })
  t.Run("TestAPITransformEnvelopeCarriesReferenceGraph", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestAPITransformEnvelopeCarriesReferenceGraph"), root)
    observeTestAPITransformEnvelopeCarriesReferenceGraph(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIAPITransformUsesCurrentDirectory", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestCLIAPITransformUsesCurrentDirectory"), root)
    observeTestCLIAPITransformUsesCurrentDirectory(t, root, runCLIContractCommand)
  })
  t.Run("TestCLICommandHelpAliases", func(t *testing.T) {
    root := ""
    observeTestCLICommandHelpAliases(t, root, runCLIContractCommand)
  })
  t.Run("TestCLICommandRejectsMissingProjectArgument", func(t *testing.T) {
    root := ""
    observeTestCLICommandRejectsMissingProjectArgument(t, root, runCLIContractCommand)
  })
  t.Run("TestCLICommandVersionAliases", func(t *testing.T) {
    root := ""
    observeTestCLICommandVersionAliases(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIProjectBuildAllowsUnusedTypeParametersOnOverloadSignatures", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestCLIProjectBuildAllowsUnusedTypeParametersOnOverloadSignatures"), root)
    observeTestCLIProjectBuildAllowsUnusedTypeParametersOnOverloadSignatures(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIProjectBuildBlocksSemanticDiagnostics", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestCLIProjectBuildBlocksSemanticDiagnostics"), root)
    observeTestCLIProjectBuildBlocksSemanticDiagnostics(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIProjectBuildBlocksSyntacticDiagnostics", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestCLIProjectBuildBlocksSyntacticDiagnostics"), root)
    observeTestCLIProjectBuildBlocksSyntacticDiagnostics(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIProjectBuildBlocksUnusedParameters", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestCLIProjectBuildBlocksUnusedParameters"), root)
    observeTestCLIProjectBuildBlocksUnusedParameters(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIProjectBuildEmitErrorRejectsManifest", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestCLIProjectBuildEmitErrorRejectsManifest"), root)
    observeTestCLIProjectBuildEmitErrorRejectsManifest(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIReportsDiagnosticsWithoutEmit", func(t *testing.T) {
    root := t.TempDir()
    materializeCLIFamily(t, filepath.Join("testdata", "cli_operation_families", "TestCLIReportsDiagnosticsWithoutEmit"), root)
    observeTestCLIReportsDiagnosticsWithoutEmit(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIRunUnknownCommandExits2", func(t *testing.T) {
    root := ""
    observeTestCLIRunUnknownCommandExits2(t, root, runCLIContractCommand)
  })
  t.Run("TestCLIAPICompilePreservesOutsideOutputKey", func(t *testing.T) {
    observeTestCLIAPICompilePreservesOutsideOutputKey(t, materializeShared(t), runCLIContractCommand)
  })
  // TestCLICommandAcceptsProjectFlagAliases verifies that -p and --project each
  // check the config they name.
  //
  // The nested config emits by itself, so --noEmit behind the alias has to reach
  // the build too. TestMainAliasBranches compares the normalized arguments.
  //
  //  1. Run the command with -p and with --project on the nested config.
  //  2. Require status zero and no bin/index.js.
  //  3. Run the same config without --noEmit and require bin/index.js.
  //
  // Testing behavioral-verification: The dispatcher builds the named config for both aliases, and its status and files on disk are read.
  // Testing independent-expectations: The authored outDir of the nested config names the only output, which --noEmit forbids.
  // Testing distinguishing-cases: The build without --noEmit writes the file whose absence the two aliases show.
  // Testing execution-ownership: The case owns its copy of the shared source, and each command closes its own Program.
  t.Run("TestCLICommandAcceptsProjectFlagAliases", func(t *testing.T) {
    root := materializeShared(t)
    config := filepath.Join(root, "nested", "tsconfig.app.json")
    script := filepath.Join(root, "bin", "index.js")
    for _, flag := range []string{"-p", "--project"} {
      if code, out, errOut := runCLIContractCommand(t, flag, config, "--noEmit"); code != 0 {
        t.Errorf("%s alias failed: code=%d stdout=%q stderr=%q", flag, code, out, errOut)
      }
      if _, err := os.Stat(script); !os.IsNotExist(err) {
        t.Errorf("%s alias should not emit JavaScript: %v", flag, err)
      }
    }
    if code, out, errOut := runCLIContractCommand(t, "-p", config); code != 0 {
      t.Errorf("emitting build failed: code=%d stdout=%q stderr=%q", code, out, errOut)
    }
    if _, err := os.Stat(script); err != nil {
      t.Errorf("the named config was not built: %v", err)
    }
  })
  t.Run("TestCLICommandCheckAliasSuppressesEmit", func(t *testing.T) {
    observeTestCLICommandCheckAliasSuppressesEmit(t, materializeShared(t), runCLIContractCommand)
  })
  t.Run("TestCLICommandRunsProjectFromCurrentDirectory", func(t *testing.T) {
    observeTestCLICommandRunsProjectFromCurrentDirectory(t, materializeShared(t), runCLIContractCommand)
  })
}

// invokeInCurrentDirectory preserves omitted cwd by changing the actual native
// directory with test-owned restoration; the command still asks the process for it.
//
// Private Go helpers retain native review grounds rather than unsupported export-host annotations.
// Common: Principled implementation: testing.T.Chdir changes the actual native process directory before omitted cwd reaches real os.Getwd.
// Common: Clear and simple design: One actual directory change precedes the explicitly supplied closure.
// Common: Prohibited implementation shortcuts: No subprocess is called a unit, expected response fabricated, failure skipped or previous compiler result replayed.
// Common: Meaningful documentation: Native prose names actual operation, owner and limits; the caller declares fixture/config and producer observations.
// Portability: OS-neutral implementation: Native Go path/writer/testing APIs preserve platform semantics without shell, symlink fixtures or forced separators.
// Performance: Efficient algorithms: One native cwd change introduces no recursive input processing.
// Performance: Reuse equivalent work: The helper does not replay a cwd resolver or prior result.
// Performance: Bound retention and release resources: Subtest cleanup restores cwd before aggregate-owned fixture removal; no parallel test or ancestor is permitted.
func invokeInCurrentDirectory(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string), args ...string) (int, string, string) {
  t.Helper()
  t.Chdir(root)
  return invoke(t, args...)
}

// materializeCLIFamily copies each authored static fixture once to its owning
// fresh root; configurations and source are read from maintained testdata.
//
// Private Go helpers retain native review grounds rather than unsupported export-host annotations.
// Common: Principled implementation: Actual static authored config/source bytes are copied once per immutable family; symlink fixtures are rejected.
// Common: Clear and simple design: WalkDir reads maintained fixture files and writes one declared fresh owner root.
// Common: Prohibited implementation shortcuts: No subprocess is called a unit, expected response fabricated, failure skipped or previous compiler result replayed.
// Common: Meaningful documentation: Native prose names actual operation, owner and limits; the caller declares fixture/config and producer observations.
// Portability: OS-neutral implementation: Native Go path/writer/testing APIs preserve platform semantics without shell, symlink fixtures or forced separators.
// Performance: Efficient algorithms: One traversal and one read/write per authored file scale with real fixture bytes.
// Performance: Reuse equivalent work: Each case copies the few files of its own project; no Program result is replayed.
// Performance: Bound retention and release resources: Each file byte slice is local to its synchronous visit; testing.TempDir owns removal after the command has closed its Program.
func materializeCLIFamily(t *testing.T, source, destination string) {
  t.Helper()
  err := filepath.WalkDir(source, func(path string, entry fs.DirEntry, err error) error {
    if err != nil {
      return err
    }
    rel, err := filepath.Rel(source, path)
    if err != nil {
      return err
    }
    target := filepath.Join(destination, rel)
    if entry.IsDir() {
      return os.MkdirAll(target, 0o755)
    }
    if entry.Type()&os.ModeSymlink != 0 {
      return fmt.Errorf("fixture symlink forbidden: %s", path)
    }
    contents, err := os.ReadFile(path)
    if err != nil {
      return err
    }
    return os.WriteFile(target, contents, 0o644)
  })
  if err != nil {
    t.Fatalf("materialize CLI family: %v", err)
  }
}

// observeTestCLIAPICompileAndTransform verifies memory JavaScript/declaration/maps,
// exact source/completeness population and reference graph JSON without disk emission.
//
// Each of the two commands loads the project itself, the first to emit into memory and the second to print sources.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Request api-compile and decode its actual JSON response.
//  2. Check the literal bin/index.js export, empty diagnostics and disk absence.
//  3. Request api-transform and check index.ts source, empty diagnostics and disk absence.
//
// Testing behavioral-verification: Actual response writers carry original index42 plus baseline helper/model/isolated and legacy decorated source, JavaScript/declarations/both maps, exact completeness and connected/empty graph nodes in JSON with no disk output or diagnostics. Configured metadata appears in compiled JavaScript but not in the actual transform source records.
// Testing independent-expectations: Literal project-relative source/output keys, api-ok/upper/index answer syntax, authored imports and exact source population ground the assertions. Required text fragments do not constrain printer whitespace; JSON boolean presence does not independently prove native filesystem case policy.
// Testing distinguishing-cases: Two command adapters share one fixture; successful compile and transform are distinct from the serialized diagnostic case.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIAPICompileAndTransform(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {
  t.Run("compile_response", func(t *testing.T) {

    // The aggregate materialized the authored project once before this observer.

    // Compile assertion: api-compile returns emitted JavaScript as JSON and must
    // not write to the project outDir as a side effect.
    code, out, errOut := invoke(t, "api-compile", "--cwd", root)
    if code != 0 {
      t.Fatalf("api-compile failed: code=%d stdout=%q stderr=%q", code, out, errOut)
    }
    var compiled cliContractCompileResult
    if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &compiled); err != nil {
      t.Fatalf("api-compile JSON decode failed: %v\n%s", err, out)
    }
    if len(compiled.Diagnostics) != 0 {
      t.Fatalf("api-compile should not report diagnostics: %#v", compiled.Diagnostics)
    }
    if !strings.Contains(compiled.Output["bin/index.js"], "exports.answer") {
      t.Fatalf("api-compile output missing emitted JavaScript: %#v", compiled.Output)
    }
    sources := []string{"index", "src/decorated/main", "src/decorated/types", "src/helpers", "src/isolated", "src/main", "src/nested/model"}
    if len(compiled.Output) != len(sources)*4 {
      t.Errorf("compile output count = %d, want %d", len(compiled.Output), len(sources)*4)
    }
    for _, source := range sources {
      for _, suffix := range []string{".js", ".d.ts", ".js.map", ".d.ts.map"} {
        name := "bin/" + source + suffix
        text, present := compiled.Output[name]
        if !present || text == "" {
          t.Errorf("compile memory output absent: %s", name)
        }
        if strings.HasSuffix(suffix, ".map") && !json.Valid([]byte(text)) {
          t.Errorf("compile map invalid: %s", name)
        }
      }
    }
    if !strings.Contains(compiled.Output["bin/src/main.js"], "api-ok") || !strings.Contains(compiled.Output["bin/src/main.d.ts"], "upper: string") {
      t.Error("baseline compile values/declarations absent")
    }
    if !regexp.MustCompile(`console\.log\(\s*message\s*\)`).MatchString(compiled.Output["bin/src/main.js"]) {
      t.Error("baseline compiled console.log(message) call absent")
    }
    if !strings.Contains(compiled.Output["bin/src/decorated/main.js"], "design:type") {
      t.Error("configured decorator metadata positive control absent from compiled JavaScript")
    }
    if _, err := os.Stat(filepath.Join(root, "bin", "index.js")); !os.IsNotExist(err) {
      t.Fatalf("api-compile wrote JavaScript to disk: %v", err)
    }

  })
  t.Run("transform_response", func(t *testing.T) {
    // Transform assertion: api-transform returns parsed TypeScript source text
    // under the same relative key style used by the TypeScript wrapper.
    code, out, errOut := invoke(t, "api-transform", "--cwd", root)
    if code != 0 {
      t.Fatalf("api-transform failed: code=%d stdout=%q stderr=%q", code, out, errOut)
    }
    var transformed cliContractTransformResult
    if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &transformed); err != nil {
      t.Fatalf("api-transform JSON decode failed: %v\n%s", err, out)
    }
    if !strings.Contains(transformed.TypeScript["index.ts"], "answer: number") {
      t.Fatalf("api-transform source missing expected declaration: %#v", transformed.TypeScript)
    }
    expectedSources := []string{"index.ts", "src/decorated/main.ts", "src/decorated/types.ts", "src/helpers.ts", "src/isolated.ts", "src/main.ts", "src/nested/model.ts"}
    actualSources := make([]string, 0, len(transformed.TypeScript))
    for name := range transformed.TypeScript {
      actualSources = append(actualSources, name)
    }
    slices.Sort(actualSources)
    if !slices.Equal(actualSources, expectedSources) {
      t.Errorf("transform source keys = %v, want %v", actualSources, expectedSources)
    }
    if !strings.Contains(transformed.TypeScript["src/main.ts"], "api-ok") || !strings.Contains(transformed.TypeScript["src/helpers.ts"], "value.toUpperCase()") || !strings.Contains(transformed.TypeScript["src/nested/model.ts"], "interface Model") || !strings.Contains(transformed.TypeScript["src/isolated.ts"], "isolated: number = 2") {
      t.Error("baseline transform source literals absent")
    }
    if !regexp.MustCompile(`console\.log\(\s*message\s*\)`).MatchString(transformed.TypeScript["src/main.ts"]) {
      t.Error("baseline source console.log(message) call absent")
    }
    if !strings.Contains(transformed.TypeScript["src/decorated/main.ts"], "@log()") || !strings.Contains(transformed.TypeScript["src/decorated/types.ts"], "class Payload") || strings.Contains(transformed.TypeScript["src/decorated/main.ts"], "design:type") {
      t.Error("decorated transform source/metadata separation differs")
    }
    var wire map[string]json.RawMessage
    if err := json.Unmarshal([]byte(out), &wire); err != nil {
      t.Fatal(err)
    }
    var complete []string
    if err := json.Unmarshal(wire["dependenciesComplete"], &complete); err != nil {
      t.Fatalf("actual completeness JSON: %v", err)
    }
    slices.Sort(complete)
    if !slices.Equal(complete, expectedSources) {
      t.Errorf("native source completeness = %v, want %v", complete, expectedSources)
    }
    if raw, present := wire["dependencies"]; present && string(raw) != "null" {
      t.Errorf("plugin-free dependencies should be omitted/null, got %s", raw)
    }
    var graph driver.TransformGraph
    if err := json.Unmarshal(wire["graph"], &graph); err != nil {
      t.Fatalf("actual graph JSON: %v", err)
    }
    edges := append([]string{}, graph.Edges["src/main.ts"]...)
    slices.Sort(edges)
    if !slices.Equal(edges, []string{"src/helpers.ts", "src/nested/model.ts"}) {
      t.Errorf("baseline graph edges = %v", edges)
    }
    if !slices.Equal(graph.Edges["src/decorated/main.ts"], []string{"src/decorated/types.ts"}) {
      t.Errorf("decorated type dependency edge = %v", graph.Edges["src/decorated/main.ts"])
    }
    for _, name := range []string{"index.ts", "src/decorated/types.ts", "src/helpers.ts", "src/isolated.ts", "src/nested/model.ts"} {
      leaf, present := graph.Edges[name]
      if !present || len(leaf) != 0 {
        t.Errorf("explicit graph leaf %s = %v, present %t", name, leaf, present)
      }
    }
    var graphFields map[string]json.RawMessage
    if err := json.Unmarshal(wire["graph"], &graphFields); err != nil {
      t.Fatal(err)
    }
    var casePolicy bool
    rawPolicy, present := graphFields["useCaseSensitiveFileNames"]
    if !present || json.Unmarshal(rawPolicy, &casePolicy) != nil {
      t.Error("native graph case-policy JSON boolean absent")
    }
    if len(transformed.Diagnostics) != 0 {
      t.Fatalf("api-transform should not report diagnostics: %#v", transformed.Diagnostics)
    }
    if _, err := os.Stat(filepath.Join(root, "bin", "index.js")); !os.IsNotExist(err) {
      t.Fatalf("api-transform wrote JavaScript to disk: %v", err)
    }
    if _, err := os.Lstat(filepath.Join(root, "bin")); !os.IsNotExist(err) {
      t.Errorf("memory API wrote bin directory: %v", err)
    }
  })
}

// observeTestCLIAPICompilePreservesOutsideOutputKey verifies an absolute output key for an outDir outside the project.
//
// The assertion requires a native absolute matching key, not an exact output map.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Invoke api-compile with the cwd and the config whose outDir leaves the project.
//  2. Decode the emitted output map and require a native absolute key ending in outside-bin/index.js.
//
// Testing behavioral-verification: api-compile returns an absolute JavaScript key ending in /outside-bin/index.js for an outDir above cwd.
// Testing independent-expectations: The API contract retains absolute outside-cwd outputs, independently of the emitted value; the test does not require the whole output map to have one entry.
// Testing distinguishing-cases: An outside outDir distinguishes this case from normal relative output keys.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIAPICompilePreservesOutsideOutputKey(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  code, out, errOut := invoke(t, "api-compile", "--cwd", root, "--tsconfig", "outside.json")
  if code != 0 {
    t.Fatalf("api-compile failed: code=%d stdout=%q stderr=%q", code, out, errOut)
  }
  var compiled cliContractCompileResult
  if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &compiled); err != nil {
    t.Fatalf("api-compile JSON decode failed: %v\n%s", err, out)
  }

  foundOutsideKey := false
  for key := range compiled.Output {
    if filepath.IsAbs(filepath.FromSlash(key)) && strings.HasSuffix(key, "/outside-bin/index.js") {
      foundOutsideKey = true
      break
    }
  }
  if !foundOutsideKey {
    t.Fatalf("api-compile output did not preserve an absolute outside key: %#v", compiled.Output)
  }
}

// observeTestAPITransformEnvelopeCarriesReferenceGraph verifies the reference graph relationships in the source envelope.
//
// Graph membership expectations come from authored imports, global declarations and config ancestry. Additional compiler inputs are allowed; a missing graph is rejected.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Request and decode the api-transform source/graph envelope.
//  2. Require the main.ts to mytype.ts edge and ambient.d.ts global membership.
//  3. Check tsconfig.json is first and tsconfig.base.json occurs in config ancestry.
//
// Testing behavioral-verification: api-transform returns the main.ts to mytype.ts type-only edge, ambient.d.ts global and selected plus extended configuration paths.
// Testing independent-expectations: Literal fixture relationships define the expected graph; membership assertions allow unrelated additional compiler inputs.
// Testing distinguishing-cases: The fixture combines a type-only edge, ambient global and extends chain; a missing graph fails before its three independent fields are inspected.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestAPITransformEnvelopeCarriesReferenceGraph(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  code, out, errOut := invoke(t, "api-transform", "--cwd", root)
  if code != 0 {
    t.Fatalf("api-transform failed: code=%d stderr=%q", code, errOut)
  }

  var result apiTransformResultWithGraph
  if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &result); err != nil {
    t.Fatalf("envelope is not valid JSON: %v\nstdout=%q", err, out)
  }
  if result.Graph == nil {
    t.Fatalf("envelope has no graph section: %q", out)
  }
  if !slices.Contains(result.Graph.Edges["main.ts"], "mytype.ts") {
    t.Fatalf("type-only edge main.ts -> mytype.ts missing: %v", result.Graph.Edges)
  }
  if !slices.Contains(result.Graph.Globals, "ambient.d.ts") {
    t.Fatalf("globals missing ambient.d.ts: %v", result.Graph.Globals)
  }
  if len(result.Graph.Configs) < 2 || result.Graph.Configs[0] != "tsconfig.json" {
    t.Fatalf("configs must start with tsconfig.json and include its extends chain: %v", result.Graph.Configs)
  }
  if !slices.ContainsFunc(result.Graph.Configs, func(config string) bool {
    return strings.HasSuffix(config, "tsconfig.base.json")
  }) {
    t.Fatalf("configs missing extended tsconfig.base.json: %v", result.Graph.Configs)
  }
}

// observeTestCLIAPITransformUsesCurrentDirectory verifies source selection with omitted cwd.
//
// The actual process cwd is changed and restored by the owner; the response is not supplied by a fake cwd resolver.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Change the actual cwd to the fixture root and invoke api-transform without a cwd flag.
//  2. Decode the response and require value: number in index.ts.
//
// Testing behavioral-verification: api-transform without --cwd returns the index.ts declaration from the current process fixture directory.
// Testing independent-expectations: The authored source declaration and project-relative key define the response, independently of the adapter implementation.
// Testing distinguishing-cases: Omitting --cwd and setting the process directory exercises the implicit cwd path rather than the explicit override used by sibling API cases.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIAPITransformUsesCurrentDirectory(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  code, out, errOut := invokeInCurrentDirectory(t, root, invoke, "api-transform")
  if code != 0 {
    t.Fatalf("api-transform from cwd failed: code=%d stdout=%q stderr=%q", code, out, errOut)
  }
  var transformed cliContractTransformResult
  if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &transformed); err != nil {
    t.Fatalf("api-transform JSON decode failed: %v\n%s", err, out)
  }
  if !strings.Contains(transformed.TypeScript["index.ts"], "value: number") {
    t.Fatalf("api-transform did not return cwd project source: %#v", transformed.TypeScript)
  }
}

// observeTestCLICommandCheckAliasSuppressesEmit verifies successful check with no JavaScript publication.
//
// The config emits by itself, as the case that runs from the current directory shows on the same project.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Invoke check with the explicit fixture cwd.
//  2. Require status zero and absence of bin/index.js.
//
// Testing behavioral-verification: check succeeds for a compilable outDir project and does not create bin/index.js.
// Testing independent-expectations: The documented check alias is analysis-only even when the configuration supports output; no output is a filesystem observation, not source inspection.
// Testing distinguishing-cases: The positive project makes an accidental emit observable; forced successful emit is covered by the manifest unit case.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLICommandCheckAliasSuppressesEmit(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  code, out, errOut := invoke(t, "check", "--cwd", root)
  if code != 0 {
    t.Fatalf("check alias failed: code=%d stdout=%q stderr=%q", code, out, errOut)
  }
  if _, err := os.Stat(filepath.Join(root, "bin", "index.js")); !os.IsNotExist(err) {
    t.Fatalf("check alias should not emit JavaScript: %v", err)
  }
}

// observeTestCLICommandHelpAliases verifies help text for all three literal help aliases.
//
// Each alias executes the real dispatcher separately. The focused text oracle checks documented sections and excludes demo rather than copying the entire help output.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Invoke -h, --help and help under separate named children.
//  2. Require status zero, Project build: and version text, and no demo text.
//
// Testing behavioral-verification: -h, --help and help return zero with Project build: and version text and without demo.
// Testing independent-expectations: The native CLI command surface supplies literal help fragments; the checks permit unrelated extra text and do not enforce empty stderr.
// Testing distinguishing-cases: Three named alias subtests cover every help input with the Project build and no-demo assertions, plus a version fragment check.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLICommandHelpAliases(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {
  for _, flag := range []string{"-h", "--help", "help"} {
    t.Run(flag, func(t *testing.T) {
      code, out, errOut := invoke(t, flag)
      if code != 0 {
        t.Fatalf("%s help alias failed: code=%d stdout=%q stderr=%q", flag, code, out, errOut)
      }
      if !strings.Contains(out, "Project build:") || !strings.Contains(out, "version") || strings.Contains(out, "demo") {
        t.Fatalf("%s help output missing expected sections:\n%s", flag, out)
      }
    })
  }
}

// observeTestCLICommandRejectsMissingProjectArgument verifies missing operands for both project aliases.
//
// Each literal alias has its own named failure identity. The requires a path argument diagnostic distinguishes missing operands from unknown commands.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Invoke -p and --project without operands in separate children.
//  2. Require status two and the literal path-argument diagnostic for each.
//
// Testing behavioral-verification: -p and --project without a path each return status two and a requires a path argument diagnostic.
// Testing independent-expectations: Both project selectors require an operand by their public argv contract; expected error text is a literal contract fragment.
// Testing distinguishing-cases: Named subtests cover both missing-value aliases; the valid absolute-path pair is tested separately.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLICommandRejectsMissingProjectArgument(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {
  for _, flag := range []string{"-p", "--project"} {
    t.Run(flag, func(t *testing.T) {
      code, out, errOut := invoke(t, flag)
      if code != 2 {
        t.Fatalf("%s without path should fail: code=%d stdout=%q stderr=%q", flag, code, out, errOut)
      }
      if !strings.Contains(errOut, "requires a path argument") {
        t.Fatalf("%s diagnostic missing required-path text: %q", flag, errOut)
      }
    })
  }
}

// observeTestCLICommandRunsProjectFromCurrentDirectory verifies default project execution from actual cwd.
//
// No argv is supplied, so real cwd lookup selects the authored config. The written script distinguishes a build from a command that did nothing.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Change the actual cwd to the fixture and invoke with no arguments.
//  2. Require status zero and two empty streams.
//  3. Require the authored marker in bin/index.js.
//
// Testing behavioral-verification: Actual empty-argv dispatch builds the project of the current directory, writes its script and leaves both quiet streams empty; this is a returned-status unit, not an OS child receipt.
// Testing independent-expectations: The no-argument compiler front door builds its cwd project rather than printing help; the authored marker value makes that observable.
// Testing distinguishing-cases: Empty argv differs from explicit help and explicit --cwd. The check alias leaves the same project without the script.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLICommandRunsProjectFromCurrentDirectory(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  code, out, errOut := invokeInCurrentDirectory(t, root, invoke)
  if code != 0 {
    t.Fatalf("bare command should build cwd project: code=%d stdout=%q stderr=%q", code, out, errOut)
  }
  if strings.Contains(out, "Usage:") {
    t.Fatalf("bare command should not print help usage: %q", out)
  }
  if out != "" || errOut != "" {
    t.Fatalf("bare quiet command streams: stdout=%q stderr=%q", out, errOut)
  }
  script, err := os.ReadFile(filepath.Join(root, "bin", "index.js"))
  if err != nil || !strings.Contains(string(script), "exports.marker = 42") {
    t.Fatalf("bare command did not build the cwd project: %v\n%s", err, script)
  }
}

// observeTestCLICommandVersionAliases verifies version metadata text for all literal aliases.
//
// Metadata values remain actual runtime values. Independent marker expectations check the output shape without generating expected text from those values.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Invoke -v, --version and version under separate named children.
//  2. Require status zero and the ttsc, commit and go markers.
//
// Testing behavioral-verification: -v, --version and version each return zero and include ttsc, commit and go metadata fragments.
// Testing independent-expectations: The native build metadata contract defines field presence; variable release values are intentionally not copied from the binary.
// Testing distinguishing-cases: Three named alias subtests cover every version input and metadata fragment; requiring go followed by a space is stricter than a bare go substring.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLICommandVersionAliases(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {
  for _, flag := range []string{"-v", "--version", "version"} {
    t.Run(flag, func(t *testing.T) {
      code, out, errOut := invoke(t, flag)
      if code != 0 {
        t.Fatalf("%s version alias failed: code=%d stdout=%q stderr=%q", flag, code, out, errOut)
      }
      for _, expected := range []string{"ttsc ", "commit", "go "} {
        if !strings.Contains(out, expected) {
          t.Fatalf("%s version output missing %q:\n%s", flag, expected, out)
        }
      }
    })
  }
}

// observeTestCLIProjectBuildAllowsUnusedTypeParametersOnOverloadSignatures verifies publication despite an unused overload-only type parameter.
//
// The implementation uses its parameter while the overload signature has a type parameter. This distinguishes declaration-only generic usage from the rejected unused implementation parameter case.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Build the authored overload fixture with forced emit.
//  2. Require success and no unused-parameter/type-parameter diagnostic phrases.
//  3. Require bin/index.js to exist.
//
// Testing behavioral-verification: Forced emit accepts an overload-only unused type parameter, produces index.js and emits no unused-type-parameter message.
// Testing independent-expectations: TypeScript permits type parameters used solely by overload declarations; actual output and forbidden diagnostics establish acceptance independently of filtering logic.
// Testing distinguishing-cases: An overload signature and used implementation parameter are the positive case; an unused implementation parameter is rejected by sibling cases.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIProjectBuildAllowsUnusedTypeParametersOnOverloadSignatures(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  code, _, stderr := invoke(t, "build", "--cwd", root, "--emit", "--quiet")
  if code != 0 {
    t.Fatalf("build failed: code=%d stderr=%q", code, stderr)
  }
  if strings.Contains(stderr, "declared but never used") || strings.Contains(stderr, "All type parameters are unused") {
    t.Fatalf("overload signature type parameters must not fail noUnused checks: %q", stderr)
  }
  if _, err := os.Stat(filepath.Join(root, "bin", "index.js")); err != nil {
    t.Fatalf("expected emitted JS: %v", err)
  }
}

// observeTestCLIProjectBuildBlocksSemanticDiagnostics verifies no publication after a semantic type error.
//
// The number-to-string assignment is authored invalid input. Its literal diagnostic and output absence distinguish semantic rejection from an unrelated nonzero exit.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Build the semantic-invalid fixture with emit requested.
//  2. Require status two and the number-to-string assignment diagnostic.
//  3. Require bin/index.js to remain absent.
//
// Testing behavioral-verification: build --emit rejects a number-to-string assignment with status two, its semantic diagnostic and no index.js.
// Testing independent-expectations: The independently invalid assignment and pre-emit diagnostic contract define rejection and the observable absence of output.
// Testing distinguishing-cases: Valid syntax isolates semantic failure; parse failure and accepted overloads are exercised separately.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIProjectBuildBlocksSemanticDiagnostics(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  // Scenario setup: using a semantic type mismatch exercises the checker path,
  // not only the config parser or syntax parser.

  // Failure assertion: the command must reject before WriteFile can create the
  // configured output path.
  code, _, errOut := invoke(t, "build", "--cwd", root, "--emit")
  if code != 2 {
    t.Fatalf("semantic build should fail: code=%d stderr=%q", code, errOut)
  }
  if !strings.Contains(errOut, "Type 'number' is not assignable to type 'string'") {
    t.Fatalf("semantic diagnostic missing expected message: %q", errOut)
  }
  if _, err := os.Stat(filepath.Join(root, "bin", "index.js")); !os.IsNotExist(err) {
    t.Fatalf("semantic failure should not emit JavaScript: %v", err)
  }
}

// observeTestCLIProjectBuildBlocksSyntacticDiagnostics verifies no publication after a malformed variable declaration.
//
// Valid preceding code cannot justify partial JavaScript publication when the later declaration is syntactically invalid. The retained literal diagnostic identifies that branch.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Build the fixture containing the malformed const declaration.
//  2. Require status two and Variable declaration expected in stderr.
//  3. Require bin/index.js to remain absent.
//
// Testing behavioral-verification: build --emit rejects const = ; with status two, Variable declaration expected and no index.js.
// Testing independent-expectations: The malformed declaration violates TypeScript grammar and must block forced output; filesystem absence is observed after direct dispatch completes.
// Testing distinguishing-cases: Valid preceding console code does not permit partial output.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIProjectBuildBlocksSyntacticDiagnostics(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  code, _, errOut := invoke(t, "build", "--cwd", root, "--emit")
  if code != 2 {
    t.Fatalf("syntactic build should fail: code=%d stderr=%q", code, errOut)
  }
  if !strings.Contains(errOut, "Variable declaration expected") {
    t.Fatalf("syntactic diagnostic missing expected message: %q", errOut)
  }
  if _, err := os.Stat(filepath.Join(root, "bin", "index.js")); !os.IsNotExist(err) {
    t.Fatalf("syntactic failure should not emit JavaScript: %v", err)
  }
}

// observeTestCLIProjectBuildBlocksUnusedParameters verifies no publication after an unused implementation parameter.
//
// The diagnostic accepts two existing upstream wordings for the same unused parameter. Output absence remains an independent assertion rather than following from status alone.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Build the fixture with the unused implementation parameter.
//  2. Require status two and one of the two retained unused diagnostic phrases.
//  3. Require bin/index.js to remain absent.
//
// Testing behavioral-verification: build --emit rejects an unused implementation parameter with status two, an unused diagnostic and no index.js.
// Testing independent-expectations: noUnusedParameters defines the negative compiler case; either supported diagnostic rendering is accepted without generating an expectation from the implementation.
// Testing distinguishing-cases: The real unused implementation parameter differs from permitted overload type parameters.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIProjectBuildBlocksUnusedParameters(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  code, _, errOut := invoke(t, "build", "--cwd", root, "--emit")
  if code != 2 {
    t.Fatalf("unused-parameter build should fail: code=%d stderr=%q", code, errOut)
  }
  if !strings.Contains(errOut, "'unused' is declared but its value is never read") &&
    !strings.Contains(errOut, "'unused' is declared but never used") {
    t.Fatalf("unused-parameter diagnostic missing expected message: %q", errOut)
  }
  if _, err := os.Stat(filepath.Join(root, "bin", "index.js")); !os.IsNotExist(err) {
    t.Fatalf("unused-parameter failure should not emit JavaScript: %v", err)
  }
}

// observeTestCLIProjectBuildEmitErrorRejectsManifest verifies manifest absence after declaration emission fails.
//
// The anonymous exported class has a private hidden member that triggers TS4094. A failed emit may have partial outputs; this observer specifically rejects publication of a complete-build manifest.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Build with declaration emission and a requested manifest path.
//  2. Require nonzero status plus error, TS4094, emit failed and incomplete-build diagnostics.
//  3. Require the manifest path to remain absent.
//
// Testing behavioral-verification: Declaration emit of an exported anonymous class with a private field fails, reports TS4094 plus incomplete-build context and publishes no manifest.
// Testing independent-expectations: TypeScript declaration visibility rules supply the independently invalid emit; a success manifest would falsely certify a failed output generation.
// Testing distinguishing-cases: An emit-only diagnostic differs from earlier source semantic or syntactic rejection; nonzero status is allowed to be any failure code.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIProjectBuildEmitErrorRejectsManifest(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  manifest := filepath.Join(root, "manifest.json")
  provenance := filepath.Join(root, "provenance.json")
  code, out, errOut := invoke(t, "build", "--cwd", root, "--emit", "--manifest", manifest, "--emit-provenance-json", provenance)
  if code == 0 {
    t.Fatalf("build succeeded: %s %s", out, errOut)
  }
  // The files that were written stay owned although the build failed.
  var owners map[string][]string
  readBuildModeArtifact(t, provenance, &owners)
  if owners == nil {
    t.Fatal("a build with emit diagnostics published no ledger of its writes")
  }
  for output := range owners {
    if _, err := os.Stat(output); err != nil {
      t.Errorf("the ledger names an output that was not written: %v", err)
    }
  }
  for _, text := range []string{"error", "TS4094", "ttsc: emit failed", "build output is incomplete"} {
    if !strings.Contains(errOut, text) {
      t.Fatalf("missing %q: %s", text, errOut)
    }
  }
  if _, err := os.Stat(manifest); !os.IsNotExist(err) {
    t.Fatalf("incomplete build published a manifest: %v", err)
  }
}

// observeTestCLIReportsDiagnosticsWithoutEmit verifies serialized error diagnostics from source transformation.
//
// The transform response remains valid JSON even though the authored type error makes status nonzero. The category oracle does not claim an exact complete diagnostic list.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Invoke api-transform on the invalid type fixture.
//  2. Require status two and decode the actual JSON diagnostics.
//  3. Require a nonempty list whose first category is error.
//
// Testing behavioral-verification: api-transform returns failure status two while stdout retains JSON with an error diagnostic for a number-to-string assignment.
// Testing independent-expectations: The API envelope contract preserves machine-readable diagnostics on failure; the authored invalid assignment provides an independent negative input.
// Testing distinguishing-cases: Failure with a usable JSON envelope distinguishes this adapter from stderr-only build rejection; exact diagnostic text and the complete diagnostic list are not asserted.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIReportsDiagnosticsWithoutEmit(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {

  // Scenario setup: one strict type error is enough to exercise the diagnostic
  // path while keeping the expected JSON result small and deterministic.

  // Diagnostic assertion: the owning run dispatcher executes directly, so this
  // checks its returned status rather than an OS child exit code.
  code, out, errOut := invoke(t, "api-transform", "--cwd", root)
  if code != 2 {
    t.Fatalf("api-transform should fail with diagnostics: code=%d stdout=%q stderr=%q", code, out, errOut)
  }
  var transformed cliContractTransformResult
  if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &transformed); err != nil {
    t.Fatalf("diagnostic JSON decode failed: %v\nstdout=%s\nstderr=%s", err, out, errOut)
  }
  if len(transformed.Diagnostics) == 0 || transformed.Diagnostics[0].Category != "error" {
    t.Fatalf("expected serialized error diagnostics: %#v", transformed.Diagnostics)
  }
}

// observeTestCLIRunUnknownCommandExits2 verifies empty stdout and an unknown-command error.
//
// The literal fly-to-mars input distinguishes this focused rejection from positive command execution. This direct unit observes the returned status, not native os.Exit transport.
// Fixture materialization and the visible execution owner remain outside this observer.
//
//  1. Invoke fly-to-mars through the supplied actual dispatcher.
//  2. Require status two, empty stdout and unknown command in stderr.
//
// Testing behavioral-verification: fly-to-mars returns status two, empty stdout and an unknown command stderr fragment.
// Testing independent-expectations: An unsupported command label is a usage error; empty stdout separates command failure from a JSON result or help response.
// Testing distinguishing-cases: This distinct unknown label complements demo rejection and adds the empty stdout assertion.
// Testing execution-ownership: The named aggregate supplies the declared fixture and actual closure; this observer owns only original argv/result assertions. The command loads and closes its own Program, and no response is replayed.
func observeTestCLIRunUnknownCommandExits2(t *testing.T, root string, invoke func(*testing.T, ...string) (int, string, string)) {
  code, stdout, stderr := invoke(t, "fly-to-mars")
  if code != 2 || stdout != "" || !strings.Contains(stderr, "unknown command") || !strings.Contains(stderr, "fly-to-mars") || !strings.Contains(stderr, "--help") {
    t.Fatalf("unknown command mismatch: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
}
