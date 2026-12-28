package main

import (
  "errors"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// TestServeSessionFollowsEveryContentMapperInput verifies a resident session
// maps a file only with permission, and maps it again when anything its answer
// came from moved.
//
// A mapper reads files the compiler never sees. A session that did not observe
// them would answer with the types of an older schema, and one that could not
// tell them from the mapped text would map the project on every request.
//
//  1. Load a project with a mapped file without permission.
//  2. Load it with permission and ask again without a change.
//  3. Edit the mapped file, the configuration and the mapper's schema, and ask
//     twice after each. Every reload closes the Program it replaces, and one that
//     fails closes its own.
//  4. Let the mapper name its schema by a relative path, which no request could
//     observe. Require an error instead of a session.
//
// @evidence contracts/testing.md#behavioral-verification The real resident session loads the project through TypeScript-Go's content mappers; the published literal types, the reported diagnostics and the requests the mapper received are read.
// @evidence contracts/testing.md#independent-expectations The mapped number and the schema are authored, so the literal of the type alias follows from them; TS18068 is TypeScript's diagnostic for a mapper without permission.
// @evidence contracts/testing.md#distinguishing-cases A denied load starts no mapper. A source, a configuration and an external schema change each reach the graph, while an unchanged request after each sends the mapper nothing. A relative dependency refuses the session.
// @evidence contracts/testing.md#execution-ownership The mapper answers its protocol in this process, so nothing is started. Each session is closed and the project is the test's own temporary directory.
func TestServeSessionFollowsEveryContentMapperInput(t *testing.T) {
  root := t.TempDir()
  config := `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "strict": true, "noEmit": true, "target": "ES2022", "module": "commonjs" },
  "contentMappers": [{ "package": "minimal-mapper", "extensions": [".data"] }],
  "files": ["index.ts"]
}`
  settings := filepath.Join(root, "tsconfig.json")
  data := filepath.Join(root, "answer.data")
  schema := filepath.Join(root, "node_modules", "minimal-mapper", "schema.txt")
  writeGraphFile(t, settings, config)
  writeGraphFile(t, filepath.Join(root, "index.ts"), "import { answer } from \"./answer.data\";\nexport const check: number = answer;\n")
  writeGraphFile(t, data, "42\n")
  writeGraphFile(t, schema, "literal")
  writeGraphFile(t, filepath.Join(root, "node_modules", "minimal-mapper", "package.json"), `{
  "name": "minimal-mapper",
  "version": "1.0.0",
  "typescript": { "contentMapper": { "exec": ["mapper"], "dynamicConfig": true } }
}`)
  watched := schema
  log := contentmapper.Serve(contentmapper.Mapper{
    Open: func(string) map[string]any {
      return map[string]any{"configIdentity": "schema", "watchedFiles": []string{watched}}
    },
    Transform: func(_, content string) string {
      value := strings.TrimSpace(content)
      if kind, err := os.ReadFile(schema); err != nil || string(kind) != "literal" {
        value = "number"
      }
      return "export declare const answer: " + value + ";\nexport type Answer = typeof answer;\n"
    },
  })
  mapped := func(dump *graph.Dump) *graph.DumpNode {
    for index := range dump.Nodes {
      if dump.Nodes[index].Name == "Answer" {
        return &dump.Nodes[index]
      }
    }
    return nil
  }

  denied, err := newGraphSessionWithArtifacts(root, "tsconfig.json", nil, driver.LoadProgramOptions{StartContentMapper: log.Start})
  if err != nil {
    t.Fatal(err)
  }
  defer denied.Close()
  dump, _, _, err := snapshotGraphState(denied)
  if err != nil || dump == nil {
    t.Fatalf("denied load: %v", err)
  }
  if mapped(dump) != nil || len(log.Starts()) != 0 {
    t.Fatalf("a load without permission started %v", log.Starts())
  }
  if !slices.ContainsFunc(dump.Diagnostics, func(diagnostic graph.Diagnostic) bool { return diagnostic.Code == 18068 }) {
    t.Fatalf("the missing permission was not reported: %+v", dump.Diagnostics)
  }

  session, err := newGraphSessionWithArtifacts(root, "tsconfig.json", nil, driver.LoadProgramOptions{TsgoArgs: []string{"--runExternalCode"}, StartContentMapper: log.Start})
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  // A closed Program has let its mapper go.
  open := func(compiler *driver.Session) bool {
    dependencies, err := compiler.Program().ContentMapperDependencies()
    return err == nil && len(dependencies) != 0
  }
  for _, stage := range []struct {
    name     string
    move     func()
    literals []string
  }{
    {"the first load", func() {}, []string{"42"}},
    {"an edited source", func() {
      // As if only the place of the schema had mattered until this edit. The
      // edited file's mapping depends on its content again.
      held := false
      for path, state := range session.auxStates {
        if filepath.Base(path) == "schema.txt" {
          state.IdentityOnly, state.Hash = true, [32]byte{}
          session.auxStates[path], held = state, true
        }
      }
      if !held {
        t.Fatal("the session does not observe the schema")
      }
      writeGraphFile(t, data, "43\n")
    }, []string{"43"}},
    {"an edited configuration", func() {
      writeGraphFile(t, settings, config+"\n")
      // The first reload cannot record its state. The session keeps the Program
      // it had, and closes the one it gave up.
      held := session.compiler
      var refused *driver.Session
      session.disk.metadata = func(path string) diskMetadata {
        if filepath.Base(path) == "tsconfig.json" {
          return diskMetadata{}
        }
        return readDiskMetadata(path)
      }
      session.disk.read = func(path string) ([]byte, error) {
        if filepath.Base(path) == "tsconfig.json" && session.compiler != held {
          refused = session.compiler
          return nil, os.ErrPermission
        }
        return os.ReadFile(path)
      }
      _, _, _, err := snapshotGraphState(session)
      session.disk.metadata, session.disk.read = readDiskMetadata, os.ReadFile
      if !errors.Is(err, os.ErrPermission) || refused == nil || session.compiler != held || !open(held) || open(refused) {
        t.Fatalf("a refused reload: error=%v refused=%v kept=%v", err, refused != nil, session.compiler == held)
      }
    }, []string{"43"}},
    {"an edited schema", func() { writeGraphFile(t, schema, "number") }, nil},
  } {
    stage.move()
    previous := session.compiler
    dump, mode, changed, err := snapshotGraphState(session)
    if err != nil || dump == nil || !changed {
      t.Fatalf("%s was not published: changed=%v error=%v", stage.name, changed, err)
    }
    if mode == serveModeReload && (session.compiler == previous || open(previous)) {
      t.Fatalf("%s left the replaced Program open", stage.name)
    }
    node := mapped(dump)
    if node == nil || !slices.Equal(node.Literals, stage.literals) {
      t.Fatalf("%s gave %+v, want the literals %v", stage.name, node, stage.literals)
    }
    asked := log.Methods()
    if _, mode, changed, err := snapshotGraphState(session); err != nil || changed || mode != serveModeUnchanged {
      t.Fatalf("a request after %s: mode=%s changed=%v error=%v", stage.name, mode, changed, err)
    }
    if now := log.Methods(); now != asked {
      t.Fatalf("a request after %s asked the mapper again: %s", stage.name, strings.TrimPrefix(now, asked))
    }
  }

  watched = "schema.txt"
  refused, err := newGraphSessionWithArtifacts(root, "tsconfig.json", nil, driver.LoadProgramOptions{TsgoArgs: []string{"--runExternalCode"}, StartContentMapper: log.Start})
  if err == nil {
    _ = refused.Close()
  }
  if err == nil || !strings.HasPrefix(err.Error(), "ttscgraph: content mapper dependencies: ") {
    t.Errorf("a mapper with an input nobody can find gave %v", err)
  }
}
