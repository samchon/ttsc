//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeNamesWhereAnImportWouldAppear verifies a resident host says
// where the compiler looks for an import its Program could not resolve.
//
// The watch starts the whole compiler beside the host otherwise, which loads
// the same Program a second time (samchon/ttsc#2895).
//
//  1. Ask before any check: the host names nothing.
//  2. Check a project whose source imports a missing file: the place is named,
//     and the check after the question loads no other Program.
//  3. Write the file without a check: it is named as found.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler answers each question line around real checks over files on disk.
// @evidence contracts/testing.md#independent-expectations TypeScript looks for `./absent` as `absent.ts` beside the importing source.
// @evidence contracts/testing.md#distinguishing-cases No Program, a missing file and a file that appeared after the check.
// @evidence contracts/testing.md#execution-ownership The Go test owns its temporary project and starts no process.
func TestCheckServeNamesWhereAnImportWouldAppear(t *testing.T) {
  runBesideOthers(t)
  project := t.TempDir()
  config := filepath.Join(project, "tsconfig.json")
  writeFile(t, config, `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"esnext","moduleResolution":"bundler","types":[]},"files":["main.ts"]}`)
  writeFile(t, filepath.Join(project, "lint.config.json"), `{"rules":{}}`)
  writeFile(t, filepath.Join(project, "main.ts"), "// @ts-ignore\nimport \"./absent\";\n")
  base, err := parseSubcommandFlagsWithIO("check-serve", []string{"--cwd", project, "--tsconfig", config}, &bytes.Buffer{}, &bytes.Buffer{})
  if err != nil {
    t.Fatal(err)
  }
  projects := newCheckServeProjects(base, project)
  defer projects.close()
  request := func(line string) (reply serveCheckResponse) {
    t.Helper()
    var out bytes.Buffer
    if err := projects.handle(line, json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
      t.Fatal(err)
    }
    return reply
  }
  const question = `{"lookups":true}`
  if unknown := request(question); !unknown.AnswersLookups || unknown.Lookups != nil {
    t.Errorf("no Program: %+v", unknown)
  }
  if first := request("{}"); first.Status != 0 || !first.AnswersLookups || first.Lookups != nil {
    t.Fatalf("the check: %+v", first)
  }
  named := request(question)
  if named.Lookups == nil || !strings.Contains(strings.Join(named.Lookups.Lines, "\n"), "/absent.ts' does not exist.") || len(named.Lookups.Files) != 0 {
    t.Errorf("the places: %+v", named)
  }
  writeFile(t, filepath.Join(project, "absent.ts"), "export {};\n")
  if found := request(question); found.Lookups == nil || len(found.Lookups.Files) != 1 || !strings.HasSuffix(found.Lookups.Files[0], "/absent.ts") {
    t.Errorf("the file that appeared: %+v", found)
  }
  if last := request("{}"); last.Telemetry.ProgramLoads != 1 {
    t.Errorf("a question loaded another Program: %+v", last.Telemetry)
  }
}
