package compiler

import (
  "errors"
  "slices"
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
  "github.com/microsoft/TypeScript/tsc/internal/contentmapper"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// refusingResolver fails every module resolution, as a resolver whose package
// manager cannot answer does.
type refusingResolver struct {
  module.Resolver
  failure error
}

func (r refusingResolver) ResolveModuleName(string, tspath.RootedFilePath, core.ResolutionMode, module.ResolvedProjectReference) (*module.ResolvedModule, []module.DiagAndArgs, error) {
  return nil, nil, r.failure
}

// TestSelectedDiagnosticsNeedAnotherProgram verifies a query for single files
// is answered by a second Program over the same files, also where upstream can
// give one only through a mapped file, and fails where it gives none.
//
// The second Program keeps the findings of earlier queries out of the answer. A
// query that went on with the first one would report them as its own.
//
//  1. Select nothing, a file of no Program and one source twice. Require the
//     finding of the source once.
//  2. Load a project whose every file is mapped. Require a Program over the same
//     files, while a rest and a comparison keep the only one there is.
//  3. Load a project whose resolver fails, and require that failure.
//
// @evidence contracts/testing.md#behavioral-verification Runs the exported query and the steps that replace a Program over Programs loaded from memory.
// @evidence contracts/testing.md#independent-expectations The codes, the retained files and the failure are written in the case.
// @evidence contracts/testing.md#distinguishing-cases A plain file, only mapped files and a failed resolution are the three answers upstream gives to a reuse.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over in-memory projects; no mapper starts.
func TestSelectedDiagnosticsNeedAnotherProgram(t *testing.T) {
  library := ""
  for _, name := range []string{"Array<T>", "Boolean", "CallableFunction", "Function", "IArguments", "NewableFunction", "Number", "Object", "RegExp", "String"} {
    library += "interface " + name + " {}\n"
  }
  disk := vfstest.FromMap(map[string]any{
    "/project/tsconfig.json":                       `{"compilerOptions":{"noLib":true,"types":[],"strict":true},"files":["lib.d.ts","main.ts","other.ts"]}`,
    "/project/lib.d.ts":                            library,
    "/project/main.ts":                             "import \"./other\";\nexport const value: string = 1;\n",
    "/project/other.ts":                            "export const other: number = \"\";\n",
    "/mapped/tsconfig.json":                        `{"compilerOptions":{"noLib":true,"types":[]},"include":["src"],"contentMappers":[{"package":"sql-mapper","extensions":[".sql"]}]}`,
    "/mapped/node_modules/sql-mapper/package.json": `{"name":"sql-mapper","version":"1.0.0","typescript":{"contentMapper":{"exec":["mapper"]}}}`,
    "/mapped/src/first.sql":                        "first\n",
    "/mapped/src/second.sql":                       "second\n",
  }, tspath.CaseSensitive)
  var state ResidentDiagnostics

  program := loadMemoryProgram(t, disk, "/project/tsconfig.json", false)
  main := program.GetSourceFile("/project/main.ts")
  foreign := parser.ParseSourceFile(innerast.SourceFileParseOptions{FileName: "/elsewhere/main.ts", PathKey: "/elsewhere/main.ts"}, "missing;\n", core.ScriptKindTS)
  found, err := state.Selected(program, []*innerast.SourceFile{nil, foreign, main, main}, nil)
  if err != nil || len(found) != 1 || found[0].Code() != 2322 || found[0].File() != main {
    t.Errorf("the selected source has the findings %v (%v), want one 2322", found, err)
  }

  mapped := loadMemoryProgram(t, disk, "/mapped/tsconfig.json", false)
  files := mapped.GetSourceFiles()
  if len(files) != 2 || files[0].ContentMapper() == "" || files[1].ContentMapper() == "" || len(mapped.GetGlobalDiagnostics(t.Context())) == 0 {
    t.Fatalf("the mapped project holds %v", files)
  }
  if checkingProgram(t.Context(), mapped) != mapped || state.Rest(mapped) != mapped {
    t.Error("a Program of mapped files alone was replaced without its mapper")
  }
  fresh, err := state.IndependentProgram(mapped)
  if err != nil || fresh == nil || fresh == mapped || !slices.Equal(fresh.GetSourceFiles(), files) {
    t.Errorf("the mapped project has no second Program over its files (%v)", err)
  }
  host := selectedMapperHost{CompilerHost: mapped.Host(), file: files[0]}
  if own, err := host.GetContentMappedSourceFiles(files[0].ParseOptions(), nil); err != nil || own.Canonical != files[0] {
    t.Errorf("the selected mapped file was not lent: %v", err)
  }
  if other, err := host.GetContentMappedSourceFiles(files[1].ParseOptions(), nil); !errors.Is(err, contentmapper.ErrProjectUnavailable) || other.Canonical != nil {
    t.Errorf("another mapped file was answered with %v (%v)", other.Canonical, err)
  }

  failure := errors.New("the package manager gave no answer")
  parsed, _ := tsoptions.GetParsedCommandLineOfConfigFile("/project/tsconfig.json", nil, nil, tsoptions.NewDefaultParseConfigHost(disk), nil)
  options := NewProgramOptions(parsed, innercompiler.NewCompilerHost(disk, "/compiler", nil, nil, nil), false)
  options.CreateModuleResolver = func(options module.ResolverOptions) module.Resolver {
    return refusingResolver{Resolver: module.NewResolver(options), failure: failure}
  }
  unresolved, err := innercompiler.NewProgram(t.Context(), options)
  if err != nil {
    t.Fatal(err)
  }
  if found, err := state.Selected(unresolved, unresolved.GetSourceFiles(), nil); !errors.Is(err, failure) || found != nil {
    t.Errorf("a Program without resolutions answered %v (%v)", found, err)
  }
}
