package compiler

import (
  "maps"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
  "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// TestReplayProgramResolutionsReadsReferencedProjects verifies that the
// imports of a linked project reference are resolved again as the compiler
// resolved them.
//
// The compiler pretends that the outputs of a referenced project exist while it
// reads its sources, and resolves an import of an output from the source it was
// made of. A replay that asks the bare disk refuses every monorepo at each
// start, and one that asks too little accepts a dependency that is gone.
//
//  1. Load an app that links a referenced project: from its sources, from its
//     outputs, and from its outputs below the link.
//  2. Require the containing file, target and loaded file of each import.
//  3. Replay each import on the same disk, then with one entry removed, and
//     require exactly the imports that read the entry to be refused.
//  4. Drop the link before the tasks are taken, and require a refusal.
//  5. Replace a default library, and refuse what is no resolution.
//
// @evidence contracts/testing.md#behavioral-verification Real Programs over a disk in memory give the tasks, and ReplayProgramResolutions asks fresh compiler resolvers.
// @evidence contracts/testing.md#independent-expectations The authored projects state which file each import names. The removed entry states which imports must fail.
// @evidence contracts/testing.md#distinguishing-cases Sources stand beside outputs, a link beside a relative path, a mapped source beside a plain one, a missing import beside a present one, and a missing reference beside a real one.
// @evidence contracts/testing.md#execution-ownership This Go unit uses the compiler's map filesystem. It runs no mapper and starts no process.
func TestReplayProgramResolutionsReadsReferencedProjects(t *testing.T) {
  open := func(disk vfs.FS, config tspath.RootedFilePath, useSource bool) *Program {
    t.Helper()
    parsed, _ := tsoptions.GetParsedCommandLineOfConfigFile(config, nil, nil, tsoptions.NewDefaultParseConfigHost(disk), nil)
    if parsed == nil {
      t.Fatalf("no config at %s", config)
    }
    program, err := innercompiler.NewProgram(t.Context(), NewProgramOptions(parsed, innercompiler.NewCompilerHost(disk, "/compiler", nil, nil, nil), useSource))
    if err != nil {
      t.Fatal(err)
    }
    return program
  }
  key := func(task ProgramResolutionTask) string { return string(task.ContainingFile) + " " + task.Name }

  const main, other = "/repo/app/main.ts ", "/repo/app/other.ts "
  const nested = "/repo/lib/src/index.ts ./deep"
  for _, row := range []struct {
    name, options string
    useSource     bool
    want          map[string][2]string
    remove        tspath.RootedPath
    refused       []string
  }{
    {
      name: "sources", useSource: true,
      want: map[string][2]string{
        main + "lib":              {"/repo/lib/dist/index.d.ts", "/repo/lib/src/index.ts"},
        main + "lib/deep":         {"/repo/lib/dist/deep.d.ts", "/repo/lib/src/deep.ts"},
        main + "lib/absent":       {},
        main + "../lib/dist/deep": {"/repo/lib/dist/deep.d.ts", "/repo/lib/src/deep.ts"},
        other + "gone":            {},
        nested:                    {"/repo/lib/src/deep.ts", "/repo/lib/src/deep.ts"},
      },
      remove: "/repo/lib/src/deep.ts", refused: []string{main + "../lib/dist/deep", main + "lib/deep", nested},
    },
    {
      name: "outputs",
      want: map[string][2]string{
        main + "lib":                   {"/repo/lib/dist/index.d.ts", "/repo/lib/dist/index.d.ts"},
        main + "lib/deep":              {"/repo/lib/dist/deep.d.ts", "/repo/lib/dist/deep.d.ts"},
        main + "lib/absent":            {},
        main + "../lib/dist/deep":      {"/repo/lib/dist/deep.d.ts", "/repo/lib/dist/deep.d.ts"},
        other + "gone":                 {},
        other + "../lib/src/query.foo": {"/repo/lib/src/query.foo", "/repo/lib/dist/query.d.foo.ts"},
        nested:                         {"/repo/lib/src/deep.ts", "/repo/lib/dist/deep.d.ts"},
      },
      remove: "/repo/lib/dist/deep.d.ts", refused: []string{main + "../lib/dist/deep", main + "lib/deep"},
    },
    {
      name: "outputs below the link", options: `,"preserveSymlinks":true`,
      want: map[string][2]string{
        main + "lib":                   {"/repo/node_modules/lib/dist/index.d.ts", "/repo/node_modules/lib/dist/index.d.ts"},
        main + "lib/deep":              {"/repo/node_modules/lib/dist/deep.d.ts", "/repo/node_modules/lib/dist/deep.d.ts"},
        main + "lib/absent":            {},
        main + "../lib/dist/deep":      {"/repo/lib/dist/deep.d.ts", "/repo/lib/dist/deep.d.ts"},
        other + "gone":                 {},
        other + "../lib/src/query.foo": {"/repo/lib/src/query.foo", "/repo/lib/dist/query.d.foo.ts"},
        nested:                         {"/repo/lib/src/deep.ts", "/repo/lib/dist/deep.d.ts"},
      },
      remove: "/repo/node_modules/lib", refused: []string{main + "lib", main + "lib/deep"},
    },
  } {
    files := map[string]any{
      "/repo/app/tsconfig.json":                `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"` + row.options + `},"files":["main.ts","other.ts"],"references":[{"path":"../lib"},{"path":"../missing"}]}`,
      "/repo/app/main.ts":                      "import \"lib\";\nimport \"lib/deep\";\nimport \"lib/absent\";\nimport \"../lib/dist/deep\";\n",
      "/repo/app/other.ts":                     "/// <reference types=\"gone\" />\nexport {};\n",
      "/repo/lib/tsconfig.json":                `{"compilerOptions":{"composite":true,"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"contentMappers":[{"package":"mapper"}],"include":["src"]}`,
      "/repo/lib/package.json":                 `{"name":"lib","exports":{".":{"types":"./dist/index.d.ts"},"./*":{"types":"./dist/*.d.ts"}}}`,
      "/repo/lib/src/index.ts":                 "import { deep } from \"./deep\";\nexport const lib: number = deep;\n",
      "/repo/lib/src/deep.ts":                  "export const deep: number = 1;\n",
      "/repo/lib/src/query.foo":                "",
      "/repo/node_modules/lib":                 vfstest.Symlink("/repo/lib"),
      "/repo/node_modules/mapper/package.json": `{"name":"mapper","version":"1.0.0","typescript":{"contentMapper":{"exec":["mapper"],"extensions":[".foo"]}}}`,
    }
    if !row.useSource {
      files["/repo/app/other.ts"] = "/// <reference types=\"gone\" />\nimport \"../lib/src/query.foo\";\n"
      files["/repo/lib/dist/index.d.ts"] = "import { deep } from \"./deep\";\nexport declare const lib: typeof deep;\n"
      files["/repo/lib/dist/deep.d.ts"] = "export declare const deep: number;\n"
      files["/repo/lib/dist/query.d.foo.ts"] = "export declare const query: number;\n"
    }
    disk := vfstest.FromMap(files, tspath.CaseSensitive)
    program := open(disk, "/repo/app/tsconfig.json", row.useSource)
    tasks := ProgramResolutionTasks(program)
    got := map[string][2]string{}
    for _, task := range tasks {
      got[key(task)] = [2]string{string(task.ResolvedFile), string(task.TargetFile)}
      if !ReplayProgramResolutions([]ProgramResolutionTask{task}, disk) {
        t.Errorf("%s: an unchanged import was refused: %s", row.name, key(task))
      }
    }
    if !maps.Equal(got, row.want) || len(tasks) != len(row.want) {
      t.Errorf("%s: imports %v, want %v", row.name, got, row.want)
    }

    only := map[*ast.SourceFile]struct{}{program.GetSourceFile("/repo/app/main.ts"): {}}
    selected := SourceResolutionTasks(program, only)
    if len(selected) != 4 || slices.ContainsFunc(selected, func(task ProgramResolutionTask) bool { return task.SourceFile != "/repo/app/main.ts" }) {
      t.Errorf("%s: the tasks of one source are %v", row.name, selected)
    }

    if err := disk.Remove(row.remove); err != nil {
      t.Fatal(err)
    }
    refused := []string{}
    for _, task := range tasks {
      if !ReplayProgramResolutions([]ProgramResolutionTask{task}, disk) {
        refused = append(refused, key(task))
      }
    }
    slices.Sort(refused)
    if !slices.Equal(refused, row.refused) {
      t.Errorf("%s: without %s the replay refused %v, want %v", row.name, row.remove, refused, row.refused)
    }
    if row.options == "" {
      continue
    }
    // The link is gone, so nothing leads from the loaded output to its source.
    const orphan = "/repo/node_modules/lib/dist/index.d.ts ./deep"
    late := ProgramResolutionTasks(program)
    index := slices.IndexFunc(late, func(task ProgramResolutionTask) bool { return key(task) == orphan })
    if index < 0 || ReplayProgramResolutions(late[index:index+1], disk) {
      t.Errorf("%s: an output without its link was accepted (task %d)", row.name, index)
    }
  }

  // The compiler looks for a replacement from a made-up file beside the config,
  // and its key loses the case of the directory on this disk.
  disk := vfstest.FromMap(map[string]any{
    "/Repo/App/tsconfig.json":                           `{"compilerOptions":{"lib":["es5"],"libReplacement":true,"types":[]},"files":["main.ts"]}`,
    "/Repo/App/main.ts":                                 "export {};\n",
    "/Repo/node_modules/@typescript/lib-es5/index.d.ts": "interface Array<T> {}\n",
    "/compiler/lib.es5.d.ts":                            "interface Array<T> {}\n",
  }, tspath.CaseInsensitive)
  tasks := ProgramResolutionTasks(open(disk, "/Repo/App/tsconfig.json", false))
  if len(tasks) != 1 || tasks[0].Name != "@typescript/lib-es5" || !strings.HasPrefix(string(tasks[0].ContainingFile), "/Repo/App/__lib_node_modules_lookup_") ||
    tasks[0].ResolvedFile != "/Repo/node_modules/@typescript/lib-es5/index.d.ts" || !ReplayProgramResolutions(tasks, disk) {
    t.Fatalf("a replaced library: %+v", tasks)
  }

  unknown := tasks[0]
  unknown.Kind = ProgramResolutionKindTypeReference + 1
  if ReplayProgramResolutions([]ProgramResolutionTask{unknown}, disk) {
    t.Error("a task of no known kind was accepted")
  }
  if ReplayProgramResolutions(nil, disk) || ReplayProgramResolutions(tasks, nil) || ProgramResolutionTasks(nil) != nil || SourceResolutionTasks(nil, nil) != nil {
    t.Error("nothing to replay gave an answer")
  }
}
