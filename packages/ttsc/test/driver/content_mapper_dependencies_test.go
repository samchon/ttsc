package driver_test

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// TestContentMapperDependenciesFollowTheUpstreamProject verifies declared
// mapper inputs survive both native dependency and graph metadata.
//
// A mapper can read a schema without changing its SQL file, so source hashes
// alone cannot authorize reuse of types that depend on its project settings.
//
//  1. Load one dynamic mapper with an external schema and require both inputs.
//  2. Change and remove the schema across fresh Programs and inspect mapped types.
//  3. Declare a relative watched file: require the named error ahead of every
//     other finding and the manifest that repairs it, then close every load.
//
// @evidence contracts/testing.md#behavioral-verification Real LoadProgram and NewTransformGraph expose manifest/schema inputs for both the source and mapped member; fresh loads read changed or absent schema and invalid declarations produce errors. Every acquired Program is closed through cleanup and explicit closure.
// @evidence contracts/testing.md#independent-expectations Literal upstream manifest and schema paths are the expected dependency set; authored string/number text and TS2322 diagnostics distinguish mapper answers independently of reported hashes.
// @evidence contracts/testing.md#distinguishing-cases Configured dynamic versus existing static and permission-disabled fixtures, changed versus absent schema, per-file completeness and malformed relative watched paths cover declaration and failure boundaries.
// @evidence contracts/testing.md#execution-ownership The Go driver runner discovers this 7.1-only entry, which loads the native compiler in-process and answers the mapper protocol in the same process over a temporary project; the end-to-end suite owns a mapper's real process.
func TestContentMapperDependenciesFollowTheUpstreamProject(t *testing.T) {
  root := writeContentMapperProject(t)
  schema := filepath.Join(root, "node_modules", "sql-mapper", "schema.txt")
  writeProjectFile(t, root, "node_modules/sql-mapper/schema.txt", "string")
  writeProjectFile(t, root, "node_modules/sql-mapper/package.json", `{"name":"sql-mapper","version":"1.0.0","typescript":{"contentMapper":{"exec":["mapper"],"dynamicConfig":true}}}`)
  watched := schema
  mapper := contentmapper.Serve(contentmapper.Mapper{
    Open: func(string) map[string]any {
      return map[string]any{"configIdentity": "schema", "watchedFiles": []string{watched}}
    },
    Transform: func(_, content string) string {
      kind, err := os.ReadFile(schema)
      if err != nil {
        kind = []byte("string")
      }
      return contentmapper.Query(content, string(kind))
    },
  })
  options := driver.LoadProgramOptions{TsgoArgs: []string{"--runExternalCode"}, StartContentMapper: mapper.Start}
  // Both relative and absolute fallback coordinates are valid, including a
  // native mapper resolving a short Windows ancestor to its long spelling.
  checkInputs := func(inputs []string) {
    t.Helper()
    if len(inputs) != 2 {
      t.Fatalf("mapper input count: %#v", inputs)
    }
    seen := map[string]bool{}
    for _, input := range inputs {
      actual := filepath.FromSlash(input)
      if !filepath.IsAbs(actual) {
        actual = filepath.Join(root, actual)
      }
      // A consumer looks each input up by the key every other list uses.
      if key := driver.TransformOutputKey(root, actual); input != key {
        t.Fatalf("mapper input %s is not the key %s", input, key)
      }
      name := filepath.Base(actual)
      if name != "package.json" && name != "schema.txt" {
        t.Fatalf("unexpected mapper input: %s", input)
      }
      expectedParent, err := os.Stat(filepath.Dir(schema))
      if err != nil {
        t.Fatal(err)
      }
      actualParent, err := os.Stat(filepath.Dir(actual))
      if err != nil {
        t.Fatal(err)
      }
      if !os.SameFile(expectedParent, actualParent) || seen[name] {
        t.Fatalf("wrong mapper input identity: %s", input)
      }
      seen[name] = true
    }
  }
  for _, kind := range []string{"string", "number", "missing"} {
    if kind == "missing" {
      if err := os.Remove(schema); err != nil {
        t.Fatal(err)
      }
    } else {
      writeProjectFile(t, root, "node_modules/sql-mapper/schema.txt", kind)
    }
    program, diags, err := driver.LoadProgram(root, "tsconfig.json", options)
    if err != nil || program == nil || len(diags) != 0 {
      t.Fatalf("load %s: %v %#v", kind, err, diags)
    }
    t.Cleanup(func() {
      if err := program.Close(); err != nil {
        t.Error(err)
      }
    })
    graph := driver.NewTransformGraph(program, root)
    checkInputs(graph.ContentMapperInputs)
    deps := program.TransformDependenciesFor(root)
    for _, file := range []string{"index.ts", "query.sql"} {
      checkInputs(deps.Dependencies[file])
    }
    diagnostics := program.Diagnostics()
    if kind == "number" {
      found := false
      for _, diagnostic := range diagnostics {
        if diagnostic.Code == 2322 {
          found = true
        }
      }
      if !found {
        t.Fatalf("schema change did not affect the mapped type: %#v", diagnostics)
      }
    } else if driver.CountErrors(diagnostics) != 0 {
      t.Fatalf("valid schema: %#v", diagnostics)
    }
    if err := program.Close(); err != nil {
      t.Fatal(err)
    }
  }
  watched = "relative.txt"
  program, diags, err := driver.LoadProgram(root, "tsconfig.json", options)
  if err != nil || program == nil || len(diags) != 0 {
    t.Fatalf("load with a relative watched file: %v %#v", err, diags)
  }
  defer program.Close()
  if findings := program.Diagnostics(); len(findings) == 0 || !findings[0].IsError() || !strings.HasPrefix(findings[0].Message, "driver: content mapper dependencies: ") {
    t.Fatalf("a relative watched file gave %#v", findings)
  }
  if inputs := driver.NewTransformGraph(program, root).ContentMapperInputs; len(inputs) != 1 || filepath.Base(filepath.FromSlash(inputs[0])) != "package.json" {
    t.Fatalf("the refused mapper keeps the inputs %q, want its manifest", inputs)
  }
}
