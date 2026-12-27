package compiler

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/contentmapper"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// TestReplayProgramResolutionsDistinguishesDiagnosticChanges verifies that
// even two failed imports must agree on why they failed (#3404).
//
//  1. Resolve an absent file and a file outside the mapper's include.
//  2. Replay each result against both disks and check a claimed file too.
//  3. Repeat an ambiguous package import with and without its diagnostic.
//  4. Change only the canonical path or diagnostics of a type directive.
//
// @evidence contracts/testing.md#behavioral-verification ReplayProgramResolutions uses fresh upstream resolvers on in-memory files. Each task starts with a result from the same compiler.
// @evidence contracts/testing.md#independent-expectations The checker names a file excluded by its mapper. An absent file has no such path. The include processor reports resolution diagnostics for imports and type directives.
// @evidence contracts/testing.md#distinguishing-cases Both directions of file replacement must fail. Unchanged failures must match even when their diagnostics are separately allocated. Isolated field edits expose comparisons based on filenames alone.
// @evidence contracts/testing.md#execution-ownership This Go unit uses the compiler's map filesystem and static mapper selection. It starts no mapper or compiler process.
func TestReplayProgramResolutionsDistinguishesDiagnosticChanges(t *testing.T) {
  mapper := &contentmapper.Mapper{Definition: contentmapper.Definition{
    Extensions: []string{".sql"},
    Include:    []string{"mapped/**/*.sql"},
  }}
  task := ProgramResolutionTask{
    ContainingFile:   "/project/main.ts",
    Kind:             ProgramResolutionKindModule,
    Mode:             core.ResolutionModeESM,
    Name:             "./outside.sql",
    currentDirectory: "/project",
    compilerOptions:  &core.CompilerOptions{ModuleResolution: core.ModuleResolutionKindBundler, OutDir: "/project/dist"},
    contentMappers: &module.ContentMapperResolution{
      Extensions:  mapper.Extensions,
      FileMatcher: contentmapper.NewFileMatcher([]*contentmapper.Mapper{mapper}, "/project", tspath.CaseSensitive),
    },
  }
  files := map[string]string{
    "/project/main.ts":                          "",
    "/project/mapped/inside.sql":                "",
    "/project/node_modules/@types/a/index.d.ts": "",
    "/project/package.json":                     `{"imports":{"#*":"./dist/*.js"}}`,
  }
  missing := vfstest.FromMap(files, tspath.CaseSensitive)
  files["/project/outside.sql"] = ""
  present := vfstest.FromMap(files, tspath.CaseSensitive)
  resolve := func(disk vfs.FS, name string) *module.ResolvedModule {
    t.Helper()
    result, _, err := task.resolver(disk, task.compilerOptions).ResolveModuleName(name, task.ContainingFile, task.Mode, nil)
    if err != nil || result == nil {
      t.Fatalf("resolve %s: %v, %v", name, result, err)
    }
    return result
  }
  matches := func(disk vfs.FS, expected programResolutionResult) bool {
    single := task
    single.expected = expected
    return ReplayProgramResolutions([]ProgramResolutionTask{single}, disk)
  }

  absent, excluded := resolve(missing, task.Name), resolve(present, task.Name)
  if absent.IsResolved() || excluded.IsResolved() || absent.UnclaimedContentMapperFile != "" || excluded.UnclaimedContentMapperFile != "/project/outside.sql" {
    t.Fatalf("missing and excluded files: %+v, %+v", absent, excluded)
  }
  if !matches(missing, moduleResolutionResult(absent)) || !matches(present, moduleResolutionResult(excluded)) {
    t.Error("unchanged unresolved import was rejected")
  }
  if matches(present, moduleResolutionResult(absent)) {
    t.Error("replay accepted an excluded mapper file")
  }
  if matches(missing, moduleResolutionResult(excluded)) {
    t.Error("replay accepted removal of an excluded mapper file")
  }

  task.Name = "./mapped/inside.sql"
  claimed := resolve(present, task.Name)
  if !claimed.ResolvedUsingExtraExtensions || !matches(present, moduleResolutionResult(claimed)) {
    t.Fatalf("unchanged claimed file: %+v", claimed)
  }
  for _, change := range []func(*module.ResolvedModule){
    func(m *module.ResolvedModule) { m.ResolvedUsingExtraExtensions = false },
    func(m *module.ResolvedModule) { m.IsCustomResolution = true },
    func(m *module.ResolvedModule) { m.ResolvedPath = "/other/inside.sql" },
  } {
    changed := *claimed
    change(&changed)
    if matches(present, moduleResolutionResult(&changed)) {
      t.Errorf("replay accepted changed mapper result: %+v", changed)
    }
  }

  task.Name = "#query"
  // An output directory without a root or config path makes this import
  // ambiguous. A fresh diagnostic with the same arguments must compare equal.
  ambiguous := resolve(present, task.Name)
  if len(ambiguous.ResolutionDiagnostics) == 0 || !matches(present, moduleResolutionResult(ambiguous)) {
    t.Fatalf("unchanged ambiguous import: %+v", ambiguous)
  }
  changed := *ambiguous
  changed.ResolutionDiagnostics = nil
  if matches(present, moduleResolutionResult(&changed)) {
    t.Error("replay ignored a new resolution diagnostic")
  }
  changed.ResolutionDiagnostics = resolve(present, "#other").ResolutionDiagnostics
  if len(changed.ResolutionDiagnostics) != len(ambiguous.ResolutionDiagnostics) || matches(present, moduleResolutionResult(&changed)) {
    t.Error("replay ignored different diagnostic arguments")
  }

  task.Kind, task.Name = ProgramResolutionKindTypeReference, "a"
  directive, _ := task.resolver(present, task.compilerOptions).ResolveTypeReferenceDirective(task.Name, task.ContainingFile, task.Mode, nil)
  if directive == nil || !directive.IsResolved() || !matches(present, typeReferenceResolutionResult(directive)) {
    t.Fatalf("unchanged type directive: %+v", directive)
  }
  other := *directive
  other.ResolvedPath = "/other/index.d.ts"
  if matches(present, typeReferenceResolutionResult(&other)) {
    t.Error("replay ignored the canonical type path")
  }
  other = *directive
  other.ResolutionDiagnostics = ambiguous.ResolutionDiagnostics
  if matches(present, typeReferenceResolutionResult(&other)) {
    t.Error("replay ignored type directive diagnostics")
  }
}
