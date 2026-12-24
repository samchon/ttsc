package driver

import (
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/core"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"
)

// TestTransformGraphReplaysCompilerResolutionSemantics loads authored native
// projects and checks selected resolver candidates, type-root membership,
// project-reference edges and observations, and semantic config selection.
// Required candidate membership is checked rather than an exact candidate set;
// the same maintained compiler supplies the Program and resolution replay.
//
// @evidence contracts/testing.md#behavioral-verification Actual LoadProgram and NewTransformGraph expose the asserted package/import/suffix/reference candidate paths and type-root listing. Additional fixtures check JSON-reference admission, a noResolve target outside the Program, unbuilt project-reference resident versus nonresident edges, and explicit versus absent or relative semantic config selection; an explicit semantic config must also own the Program's current directory while the generated wrapper's strict overlay still applies.
// @evidence contracts/testing.md#independent-expectations Required candidate paths, project-reference edge presence/absence, selected config filenames, the semantic project directory and the wrapper's authored strict option are authored literals. The explicit wildcard type root contains exactly fixture-types and no files; independent native EvalSymlinks supplies its expected directory identity. Candidates are not checked for exact equality, and the uppercase JSON expectation uses the Program's filesystem case policy; this does not independently certify that policy or the compiler's full resolver semantics. Wildcard type enumeration is not claimed for an omitted types option.
// @evidence contracts/testing.md#distinguishing-cases resolveJsonModule false/true and conditional uppercase admission contrast; noResolve retains a successful target as a candidate. Project-reference source presence and output absence differ from realized edge membership. Explicit absolute semantic config, an unmarked wrapper despite ambient metadata, and a rejected relative semantic path exercise separate selection branches.
// @evidence contracts/testing.md#execution-ownership This driver Go unit writes and cleans its own temporary projects, constructs maintained native compiler Programs in-process, and calls the owning graph operation. Each returned Program is closed; a restored empty linked-plugin manifest excludes ambient hooks, and no installed consumer or external compiler command is used. It does not substitute a literal-input-only aggregation test for this native compiler connection.
func TestTransformGraphReplaysCompilerResolutionSemantics(t *testing.T) {
  t.Setenv(LinkedPluginsEnv, "")
  root := t.TempDir()
  files := map[string]string{
    "package.json": `{
  "name": "resolver-fixture",
  "type": "module",
  "imports": { "#internal": "./src/internal.js" },
  "exports": { "./self": "./src/self.js" }
}`,
    "tsconfig.json": `{
  "compilerOptions": {
    "allowJs": true,
    "lib": ["es5"],
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "moduleSuffixes": [".native", ""],
    "target": "es2022",
    "types": ["*"]
  },
  "files": ["src/main.ts"]
}`,
    "src/main.ts": `/// <reference path="./ambient" />
/// <reference types="fixture-types" />
import { internal } from "#internal";
import { self } from "resolver-fixture/self";
import type { Folder } from "./folder/index.js";
export const value: Folder = { value: internal + self };
`,
    "src/ambient.d.ts": `declare const fixturePathGlobal: string;
`,
    "src/internal.js": `export const internal = "internal";
`,
    "src/self.js": `export const self = "self";
`,
    "src/folder/index.d.ts": `export interface Folder { value: string }
`,
    "node_modules/@types/fixture-types/package.json": `{"name":"@types/fixture-types","types":"index.d.ts","version":"1.0.0"}
`,
    "node_modules/@types/fixture-types/index.d.ts": `declare const fixtureGlobal: string;
`,
  }
  for name, contents := range files {
    location := filepath.Join(root, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(location), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(location, []byte(contents), 0o644); err != nil {
      t.Fatal(err)
    }
  }

  prog, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(diagnostics) != 0 {
    t.Fatalf("unexpected diagnostics: %#v", diagnostics)
  }
  defer prog.Close()

  graph := NewTransformGraph(prog, root)
  if graph == nil {
    t.Fatal("NewTransformGraph returned nil")
  }
  source := filepath.ToSlash(filepath.Join("src", "main.ts"))
  candidates := graph.Candidates[source]
  for _, expected := range []string{
    "package.json",
    "src/ambient.ts",
    "src/folder/index.native.d.ts",
    "src/internal.native.ts",
    "src/self.native.ts",
  } {
    if !slices.Contains(candidates, filepath.ToSlash(expected)) {
      t.Errorf("exact resolver inputs omit %q: %v", expected, candidates)
    }
  }
  typeRoot := filepath.ToSlash(filepath.Join("node_modules", "@types"))
  if !slices.Contains(graph.ResolutionInputs, typeRoot) {
    t.Fatalf("automatic type-root inputs omit %q: %v", typeRoot, graph.ResolutionInputs)
  }
  entries := graph.InputObservations[typeRoot].AccessibleEntries
  if entries == nil || !slices.Contains(entries.Directories, "fixture-types") {
    t.Fatalf("automatic type-root listing = %#v", entries)
  }
  if !slices.Equal(entries.Directories, []string{"fixture-types"}) || len(entries.Files) != 0 {
    t.Errorf("wildcard type-root exact accessible population = %#v", entries)
  }
  typeObservation := graph.InputObservations[typeRoot]
  if typeObservation.DirectoryExists == nil || !*typeObservation.DirectoryExists {
    t.Errorf("wildcard type-root directory predicate = %#v", typeObservation.DirectoryExists)
  }
  physicalTypeRoot, err := filepath.EvalSymlinks(filepath.Join(root, "node_modules", "@types"))
  if err != nil {
    t.Fatal(err)
  }
  if typeObservation.Realpath == nil || !typeObservation.Realpath.OK || filepath.Clean(typeObservation.Realpath.Path) != filepath.Clean(physicalTypeRoot) {
    t.Errorf("wildcard type-root observed identity = %#v, want %q", typeObservation.Realpath, physicalTypeRoot)
  }
  if projected := graph.InputRealpaths[typeRoot]; projected == nil || filepath.Clean(*projected) != filepath.Clean(physicalTypeRoot) {
    t.Errorf("wildcard type-root projected identity = %#v, want %q", projected, physicalTypeRoot)
  }
  if len(graph.InputProofFailures) != 0 {
    t.Fatalf("stable exact replay reported failures: %#v", graph.InputProofFailures)
  }

  for _, resolveJSON := range []bool{false, true} {
    jsonReferenceRoot := t.TempDir()
    jsonReferenceFiles := map[string]string{
      "tsconfig.json": fmt.Sprintf(`{
  "compilerOptions": {
    "lib": ["es5"],
    "module": "commonjs",
    "resolveJsonModule": %t,
    "target": "es2022"
  },
  "files": ["src/main.ts"]
}`, resolveJSON),
      "src/main.ts": `/// <reference path="./appearing.json" />
/// <reference path="./appearing.JSON" />
export const value = true;
`,
    }
    for name, contents := range jsonReferenceFiles {
      location := filepath.Join(jsonReferenceRoot, filepath.FromSlash(name))
      if err := os.MkdirAll(filepath.Dir(location), 0o755); err != nil {
        t.Fatal(err)
      }
      if err := os.WriteFile(location, []byte(contents), 0o644); err != nil {
        t.Fatal(err)
      }
    }
    jsonReferenceProgram, _, err := LoadProgram(jsonReferenceRoot, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true})
    if err != nil {
      t.Fatal(err)
    }
    defer jsonReferenceProgram.Close()
    jsonReferenceGraph := NewTransformGraph(jsonReferenceProgram, jsonReferenceRoot)
    jsonReferenceSource := filepath.ToSlash(filepath.Join("src", "main.ts"))
    jsonReferenceCandidate := filepath.ToSlash(filepath.Join("src", "appearing.json"))
    uppercaseJSONCandidate := filepath.ToSlash(filepath.Join("src", "appearing.JSON"))
    containsCandidate := slices.Contains(jsonReferenceGraph.Candidates[jsonReferenceSource], jsonReferenceCandidate)
    if containsCandidate != resolveJSON {
      t.Fatalf("resolveJsonModule=%t JSON candidates = %v", resolveJSON, jsonReferenceGraph.Candidates[jsonReferenceSource])
    }
    containsUppercaseCandidate := slices.Contains(jsonReferenceGraph.Candidates[jsonReferenceSource], uppercaseJSONCandidate)
    expectsUppercaseCandidate := resolveJSON && !(shimvfs.CaseSensitivityOf(jsonReferenceProgram.FS) == shimtspath.CaseSensitive)
    if containsUppercaseCandidate != expectsUppercaseCandidate {
      t.Fatalf("resolveJsonModule=%t uppercase JSON candidates = %v", resolveJSON, jsonReferenceGraph.Candidates[jsonReferenceSource])
    }
    if resolveJSON {
      observation := jsonReferenceGraph.InputObservations[jsonReferenceCandidate]
      if observation.FileExists == nil || *observation.FileExists {
        t.Fatalf("missing JSON path observation = %#v", observation)
      }
      if expectsUppercaseCandidate {
        uppercaseObservation := jsonReferenceGraph.InputObservations[uppercaseJSONCandidate]
        if uppercaseObservation.FileExists == nil || *uppercaseObservation.FileExists {
          t.Fatalf("missing uppercase JSON path observation = %#v", uppercaseObservation)
        }
      }
    }
  }

  noResolveRoot := t.TempDir()
  noResolveFiles := map[string]string{
    "tsconfig.json": `{
  "compilerOptions": {
    "allowJs": true,
    "lib": ["es5"],
    "module": "commonjs",
    "noResolve": true,
    "target": "es2022"
  },
  "files": ["src/main.ts"]
}`,
    "src/main.ts": `/// <reference path="./referenced" />
import { detached } from "./detached"; export { detached };`,
    "src/detached.js": `export const detached = true;`,
  }
  for name, contents := range noResolveFiles {
    location := filepath.Join(noResolveRoot, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(location), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(location, []byte(contents), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  noResolveProgram, _, err := LoadProgram(noResolveRoot, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  defer noResolveProgram.Close()
  noResolveGraph := NewTransformGraph(noResolveProgram, noResolveRoot)
  noResolveCandidates := noResolveGraph.Candidates[filepath.ToSlash(filepath.Join("src", "main.ts"))]
  if !slices.Contains(noResolveCandidates, filepath.ToSlash(filepath.Join("src", "detached.js"))) {
    t.Fatalf("successful resolution outside the Program graph was dropped: %v", noResolveCandidates)
  }
  if slices.Contains(noResolveCandidates, "src/referenced.ts") {
    t.Errorf("a path reference the compiler never followed became an input: %v", noResolveCandidates)
  }

  projectReferenceRoot := t.TempDir()
  projectReferenceFiles := map[string]string{
    "tsconfig.json": `{
  "compilerOptions": {
    "lib": ["es5"],
    "module": "commonjs",
    "moduleResolution": "node10",
    "target": "es2022"
  },
  "files": ["src/main.ts", "src/anchor.ts"],
  "references": [{ "path": "./child" }]
}`,
    "src/main.ts": `/// <reference path="../child/lib/reference" />
/// <reference path="../child/lib/index" />
export const parent = true;`,
    "src/anchor.ts": `import { child } from "../child/lib/index.js"; export { child };`,
    "child/tsconfig.json": `{
  "compilerOptions": {
    "composite": true,
    "declaration": true,
    "lib": ["es5"],
    "module": "commonjs",
    "outDir": "lib",
    "rootDir": "src",
    "target": "es2022"
  },
  "files": ["src/index.ts", "src/reference.ts"]
}`,
    "child/src/index.ts":     `export const child = true;`,
    "child/src/reference.ts": `export interface ChildReference { value: string }`,
  }
  for name, contents := range projectReferenceFiles {
    location := filepath.Join(projectReferenceRoot, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(location), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(location, []byte(contents), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  unbuiltDeclaration := filepath.Join(projectReferenceRoot, "child", "lib", "index.d.ts")
  if _, err := os.Stat(unbuiltDeclaration); !os.IsNotExist(err) {
    t.Fatalf("unbuilt project-reference declaration unexpectedly exists: %v", err)
  }
  projectReferenceProgram, projectReferenceDiagnostics, err := LoadProgram(projectReferenceRoot, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(projectReferenceDiagnostics) != 0 {
    t.Fatalf("unexpected project-reference diagnostics: %#v", projectReferenceDiagnostics)
  }
  defer projectReferenceProgram.Close()
  projectReferenceGraph := NewTransformGraph(projectReferenceProgram, projectReferenceRoot)
  if len(projectReferenceGraph.InputProofFailures) != 0 {
    t.Fatalf("unbuilt project-reference replay reported failures: %#v", projectReferenceGraph.InputProofFailures)
  }
  projectReferenceSource := filepath.ToSlash(filepath.Join("src", "main.ts"))
  projectReferenceCandidates := projectReferenceGraph.Candidates[projectReferenceSource]
  for _, expected := range []string{
    filepath.ToSlash(filepath.Join("child", "lib", "index.d.ts")),
    filepath.ToSlash(filepath.Join("child", "lib", "reference.d.ts")),
    filepath.ToSlash(filepath.Join("child", "src", "reference.ts")),
  } {
    if !slices.Contains(projectReferenceCandidates, expected) {
      t.Errorf("project-reference resolution input %q was not observed: %v", expected, projectReferenceCandidates)
    }
  }
  projectReferenceEdges := projectReferenceGraph.Edges[projectReferenceSource]
  residentReferenceSource := filepath.ToSlash(filepath.Join("child", "src", "index.ts"))
  if !slices.Contains(projectReferenceEdges, residentReferenceSource) {
    t.Fatalf("resident project-reference source was omitted from realized edges: %v", projectReferenceEdges)
  }
  extensionlessReferenceSource := filepath.ToSlash(filepath.Join("child", "src", "reference.ts"))
  if slices.Contains(projectReferenceEdges, extensionlessReferenceSource) {
    t.Fatalf("nonresident project-reference source remained a realized edge: %v", projectReferenceEdges)
  }
  rawExtensionlessReference := filepath.ToSlash(filepath.Join("child", "lib", "reference"))
  if slices.Contains(projectReferenceEdges, rawExtensionlessReference) {
    t.Fatalf("raw extensionless project-reference path remained a realized edge: %v", projectReferenceEdges)
  }
  sourceObservation := projectReferenceGraph.InputObservations[extensionlessReferenceSource]
  if sourceObservation.FileExists == nil || !*sourceObservation.FileExists {
    t.Fatalf("project-reference source existence was not preserved: %#v", sourceObservation)
  }
  outputReference := filepath.ToSlash(filepath.Join("child", "lib", "reference.d.ts"))
  outputObservation := projectReferenceGraph.InputObservations[outputReference]
  if outputObservation.FileExists == nil || *outputObservation.FileExists {
    t.Fatalf("unbuilt project-reference output absence was not preserved: %#v", outputObservation)
  }

  semanticRoot := t.TempDir()
  semanticFiles := map[string]string{
    "tsconfig.json": `{
  "compilerOptions": { "lib": ["es5"], "module": "commonjs", "target": "es2022", "types": ["*"] },
  "files": ["src/main.ts"]
}`,
    "src/main.ts": `export const value = fixtureTypeGlobal;`,
    "node_modules/@types/fixture-types/index.d.ts": `declare const fixtureTypeGlobal: string;`,
  }
  for name, contents := range semanticFiles {
    location := filepath.Join(semanticRoot, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(location), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(location, []byte(contents), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  semanticConfig := filepath.Join(semanticRoot, "tsconfig.json")
  generatedRoot := t.TempDir()
  generatedConfig := filepath.Join(generatedRoot, "tsconfig.json")
  generatedContents := fmt.Sprintf(`{"extends":%q,"compilerOptions":{"strict":true}}`, filepath.ToSlash(semanticConfig))
  if err := os.WriteFile(generatedConfig, []byte(generatedContents), 0o644); err != nil {
    t.Fatal(err)
  }
  t.Setenv(SemanticConfigPathEnv, semanticConfig)
  semanticProgram, semanticDiagnostics, err := LoadProgram(semanticRoot, generatedConfig, LoadProgramOptions{
    ForceNoEmit:        true,
    SemanticConfigPath: semanticConfig,
  })
  if err != nil {
    t.Fatal(err)
  }
  if len(semanticDiagnostics) != 0 {
    t.Fatalf("unexpected generated-wrapper diagnostics: %#v", semanticDiagnostics)
  }
  defer semanticProgram.Close()
  if got := semanticProgram.TSProgram.Options().ConfigFilePath; string(got) != filepath.ToSlash(semanticConfig) {
    t.Fatalf("generated wrapper semantic config = %q, want %q", got, filepath.ToSlash(semanticConfig))
  }
  // The compiler anchors type discovery and its current directory at the
  // parsed config's base directory, not ConfigFilePath. The user config must
  // be the parsed project while the wrapper's overlay still applies.
  if got := semanticProgram.TSProgram.GetCurrentDirectory(); string(got) != filepath.ToSlash(semanticRoot) {
    t.Fatalf("generated wrapper base directory = %q, want %q", got, filepath.ToSlash(semanticRoot))
  }
  if got := semanticProgram.TSProgram.Options().Strict; got != core.TSTrue {
    t.Fatalf("generated wrapper overlay strict = %v, want true", got)
  }
  semanticGraph := NewTransformGraph(semanticProgram, semanticRoot)
  semanticTypeRoot := filepath.ToSlash(filepath.Join("node_modules", "@types"))
  if !slices.Contains(semanticGraph.ResolutionInputs, semanticTypeRoot) {
    t.Fatalf("generated wrapper type-root inputs omit %q: %v", semanticTypeRoot, semanticGraph.ResolutionInputs)
  }
  unmarkedProgram, unmarkedDiagnostics, err := LoadProgram(semanticRoot, generatedConfig, LoadProgramOptions{ForceNoEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(unmarkedDiagnostics) != 0 {
    t.Fatalf("unexpected unmarked-wrapper diagnostics: %#v", unmarkedDiagnostics)
  }
  defer unmarkedProgram.Close()
  if got := unmarkedProgram.TSProgram.Options().ConfigFilePath; string(got) != filepath.ToSlash(generatedConfig) {
    t.Fatalf("unmarked wrapper inherited ambient semantic config = %q, want %q", got, filepath.ToSlash(generatedConfig))
  }
  invalidProgram, _, err := LoadProgram(semanticRoot, generatedConfig, LoadProgramOptions{SemanticConfigPath: "relative.json"})
  if invalidProgram != nil {
    defer invalidProgram.Close()
  }
  if err == nil {
    t.Fatal("relative semantic config path was accepted")
  }
}
