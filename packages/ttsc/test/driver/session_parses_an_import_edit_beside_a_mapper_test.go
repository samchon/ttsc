package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// Verifies that an ordinary import edit can lend its parse while the
// same session still delegates mapped imports to their producer (#3511).
//
//  1. Load a module importing a helper and a mapped query.
//  2. Remove the helper import and require one ordinary parse.
//  3. Edit the query so its mapping imports the helper. Require the new mapping and membership.
//
// @evidence contracts/testing.md#behavioral-verification ApplyAll and Apply reconstruct a session over ordinary and mapped edits. ParsedFiles counts ordinary loads and SourceText shows the mapper output.
// @evidence contracts/testing.md#independent-expectations Only the importer changed. The helper belongs only when imported. The mapper explicitly declares the new column.
// @evidence contracts/testing.md#distinguishing-cases One edit drops a dependency and the mapped edit restores it. An old mapping loses both the helper and the new column.
// @evidence contracts/testing.md#execution-ownership Go discovers this driver unit. The test answers the mapper protocol in process and closes the session.
func TestSessionParsesAnImportEditBesideAMapper(t *testing.T) {
  root := contentmapper.WriteProject(t)
  const importer = "import { query } from './query.sql'; export const name = query.name;\n"
  const dependency = "import './helper';\n"
  writeProjectFile(t, root, "helper.ts", "export {};\n")
  writeProjectFile(t, root, "index.ts", dependency+importer)
  mapper := contentmapper.Serve(contentmapper.Mapper{Transform: func(_, content string) string {
    declaration := contentmapper.Query(content, "string")
    if strings.TrimSpace(content) == "label" {
      return dependency + declaration
    }
    return declaration
  }})
  session, diags, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{
    TsgoArgs: []string{"--runExternalCode"}, StartContentMapper: mapper.Start, CountParses: true,
  })
  if err != nil || session == nil {
    t.Fatalf("session load: %v %v", err, diags)
  }
  defer session.Close()
  helper := filepath.Join(root, "helper.ts")
  if !session.Contains(helper) {
    t.Fatal("initial import did not resolve")
  }
  before := session.Program().ParsedFiles()
  _, loads := session.ApplyAll([]driver.SessionEdit{{Path: filepath.Join(root, "index.ts"), Content: importer}})
  if delta := session.Program().ParsedFiles() - before; loads != 1 || delta != 1 || session.Contains(helper) {
    t.Errorf("ordinary edit beside mapper loads=%d parses=%d, want 1 1 and no helper", loads, delta)
  }
  query := filepath.Join(root, "query.sql")
  if session.Apply(query, "label\n") || !session.Contains(helper) {
    t.Fatal("mapped import did not rebuild the helper dependency")
  }
  if text, ok := session.SourceText(query); !ok || !strings.Contains(text, "label: string") {
    t.Fatalf("edited query mapping = %q", text)
  }
}
