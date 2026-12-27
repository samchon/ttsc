package compiler_test

import (
  "encoding/json"
  "fmt"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationChecksRestoredRanges verifies that a stored report
// cannot send offsets outside a source to the diagnostic writer (#3451).
//
//  1. Compile a valid project and keep its file versions intact.
//  2. Insert a diagnostic at the end of a file or beyond it. Include a nested
//     location in a shorter file and an explanation with no location.
//  3. Restore each document and check the reports and work the reader kept.
//  4. Repair a damaged emit report on disk with declarations disabled.
//
// @evidence contracts/testing.md#behavioral-verification A compiler writes build information. A new ResidentDiagnostics restores each modified document and answers a semantic query. The resident command replaces a damaged emit record.
// @evidence contracts/testing.md#independent-expectations Byte offsets include the end of the source. The original project has no diagnostics, so checking an invalid report's owner must remove that report.
// @evidence contracts/testing.md#distinguishing-cases The end alone can exceed the file. A related position can fit its parent but exceed its own source. An empty span at EOF and a locationless message must remain reusable.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the in-memory project, bytes and readers.
func TestResidentCompilationChecksRestoredRanges(t *testing.T) {
  project := openResidentProject(t, nil, `"strict":true,"incremental":true,"declaration":false`)
  if first := project.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
    t.Fatalf("initial result: %+v", first)
  }
  program := project.program()
  anchor := project.buildInformation()
  var document map[string]json.RawMessage
  if err := json.Unmarshal([]byte(project.disk.files[anchor].text), &document); err != nil {
    t.Fatal(err)
  }
  var names []string
  if err := json.Unmarshal(document["fileNames"], &names); err != nil {
    t.Fatal(err)
  }
  id := func(name string) int {
    t.Helper()
    for i, file := range names {
      if strings.HasSuffix(file, "/"+name) {
        return i + 1
      }
    }
    t.Fatalf("missing %s in %v", name, names)
    return 0
  }
  reader, other := id("reader.ts"), id("other.ts")
  end := len(project.disk.files["/project/src/reader.ts"].text)
  outside := len(project.disk.files["/project/src/other.ts"].text) + 1
  for _, tc := range []struct {
    name, fields string
    keep         bool
  }{
    {"end", fmt.Sprintf(`"pos":%d,"end":%d,"messageChain":[{"messageText":"why","noFile":true,"pos":-1,"end":-1}]`, end, end), true},
    {"past end", fmt.Sprintf(`"pos":%d,"end":%d`, end, end+1), false},
    {"both past end", `"pos":100000,"end":100001`, false},
    {"located sentinel", `"pos":-1,"end":-1`, false},
    {"message", fmt.Sprintf(`"messageChain":[{"messageText":"why","file":%d,"end":%d}]`, other, outside), false},
    {"related", fmt.Sprintf(`"relatedInformation":[{"messageText":"where","file":%d,"end":%d}]`, other, outside), false},
  } {
    t.Run(tc.name, func(t *testing.T) {
      document["semanticDiagnosticsPerFile"] = json.RawMessage(fmt.Sprintf(
        `[[%d,[{"messageText":"cached","code":2322,"category":1,%s}]]]`, reader, tc.fields))
      data, err := json.Marshal(document)
      if err != nil {
        t.Fatal(err)
      }
      var state ResidentDiagnostics
      if !state.LoadBuildInfo(program.CommandLine(), program.Host(), anchor, data) {
        t.Fatal("declined the entire snapshot")
      }
      reports := state.Diagnostics(t.Context(), program)
      if tc.keep {
        if len(reports) != 1 || reports[0].Pos() != end || len(reports[0].MessageChain()) != 1 || state.Checked() != 0 {
          t.Errorf("lost a valid range, reports %v, checked %v", reports, state.CheckedPaths())
        }
      } else if len(reports) != 0 {
        t.Error("reused an out-of-bounds location")
      } else if paths := state.CheckedPaths(); len(paths) != 1 || paths[0] != "/project/src/reader.ts" {
        t.Errorf("checked %v, want only the reader", paths)
      }
    })
  }
  delete(document, "semanticDiagnosticsPerFile")
  document["emitDiagnosticsPerFile"] = json.RawMessage(fmt.Sprintf(
    `[[%d,[{"messageText":"damaged emit","code":2322,"category":1,"messageChain":[{"messageText":"why","end":100001}]}]]]`, reader))
  data, err := json.Marshal(document)
  if err != nil {
    t.Fatal(err)
  }
  project.disk.write(anchor, string(data))
  repaired := project.host.Compile(ResidentChange{Complete: true, Paths: []string{anchor}})
  if repaired.Declined || repaired.Status != 0 || repaired.Checked != 0 || strings.Contains(project.disk.files[anchor].text, "damaged emit") {
    t.Errorf("failed to retire an invalid emit range: %+v", repaired)
  }
}
