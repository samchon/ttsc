package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestResidentHostsLoadAgainForAChangeTheyCannotRead verifies that both resident
// hosts give up their Program when a request names a change they cannot read.
//
// A client reports each change once. A host that passed over such a name would
// answer from the old text until something else moved.
//
//  1. Load one project in the check host and in the editor host.
//  2. Change its source each time and report another file beside a name that
//     cannot be read. Require the findings of the new text from a new Program.
//  3. Report the source by its own URI. Require the new findings from the same
//     Program.
//  4. Report to the editor host documents that are no files. Require the same
//     Program.
//
// @evidence contracts/testing.md#behavioral-verification Both request handlers read the same locations and answer over one real project.
// @evidence contracts/testing.md#independent-expectations The test writes the var declaration or takes it away, so each text has its own count of findings. RFC 3986 allows no such escape, and a file URI needs a path.
// @evidence contracts/testing.md#distinguishing-cases A name that cannot be read stands beside one that can, and a virtual document beside both. Only the unreadable names cost a load.
// @evidence contracts/testing.md#execution-ownership Both hosts run in this process on one temporary project. No daemon starts.
func TestResidentHostsLoadAgainForAChangeTheyCannotRead(t *testing.T) {
  runBesideOthers(t)
  const clean, dirty = "export const a = 1;\n", "export var a = 1;\n"
  root := writeIncludedProject(t, map[string]string{"main.ts": clean, "other.ts": "export const b = 1;\n"})
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  main := filepath.Join(root, "src", "main.ts")
  document := lintTestFileURI(t, main)
  beside := lintTestFileURI(t, filepath.Join(root, "src", "other.ts"))

  base, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  projects := newCheckServeProjects(base, root)
  defer projects.close()
  editor := residentEditor(t, root)
  type answer struct {
    findings int
    program  *program
  }
  check := func(changed ...string) answer {
    t.Helper()
    line, err := json.Marshal(serveCheckRequest{Changed: changed})
    if err != nil {
      t.Fatal(err)
    }
    var out bytes.Buffer
    if err := projects.handle(string(line), json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var reply serveCheckResponse
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
      t.Fatal(err)
    }
    return answer{strings.Count(reply.Stderr, "[no-var]"), projects.projects[checkServeProjectKey(nil)].state.program}
  }
  edit := func(changed ...string) answer {
    t.Helper()
    reply := sendEditorRequest(t, editor, serveLSPRequest{Verb: "lsp-diagnostics", URI: document, Changed: changed})
    var result lspDiagnosticsResult
    if err := json.Unmarshal(reply.Result, &result); err != nil || reply.Code != 0 {
      t.Fatalf("the editor host answers code %d, error %q and %s (%v)", reply.Code, reply.Error, reply.Result, err)
    }
    return answer{len(result.Document), editor.resident.programs.entries[residentProgramKey(editor)]}
  }

  for host, ask := range map[string]func(...string) answer{"check": check, "editor": edit} {
    text, findings := clean, 0
    writeFile(t, main, text)
    previous := ask()
    if previous.findings != 0 || previous.program == nil {
      t.Fatalf("the %s host starts with %+v, want a Program without a finding", host, previous)
    }
    for _, row := range []struct {
      name, location string
      kept           bool
    }{
      {name: "a broken escape", location: "file:///%zz"},
      {name: "a URI without a path", location: "file:"},
      {name: "its own URI", location: document, kept: true},
      {name: "an empty name", location: ""},
    } {
      if text, findings = dirty, 1; previous.findings == 1 {
        text, findings = clean, 0
      }
      writeFile(t, main, text)
      next := ask(beside, row.location)
      if next.findings != findings || (next.program == previous.program) != row.kept {
        t.Errorf("the %s host after %s: %d findings and the same Program %t, want %d and %t",
          host, row.name, next.findings, next.program == previous.program, findings, row.kept)
      }
      previous = next
      previous.findings = findings
    }
  }

  held := edit()
  for _, virtual := range []string{"untitled:Untitled-1", "git:/main.ts?%7B%7D"} {
    if edit(virtual).program != held.program {
      t.Errorf("%s names no file, but the editor host loaded again", virtual)
    }
  }
}
