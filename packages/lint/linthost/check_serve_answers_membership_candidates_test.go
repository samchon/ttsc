//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
)

// TestCheckServeAnswersMembershipCandidates verifies a resident host tells
// whether a path outside its Program can move the Program's files, without
// loading another Program (samchon/ttsc#2145).
//
// A watch listed the whole Program for every created or deleted file, because
// nothing but the compiler knew which lookups had failed. The resident host
// supplies the filesystem its Program loads through, so it knows them.
//
//  1. Ask before any check: the host cannot tell. Check a project whose
//     `include` is `src`, whose source imports a missing sibling, a package that
//     resolves to its declaration file, and a package through a manifest.
//  2. Create files no lookup and no pattern names: an excluded source, a source
//     beside the project, an unread manifest and a directory of both. Each
//     answers `same`, also after the file is deleted again.
//  3. Create, one at a time and removed again, an included source, the missing
//     sibling, a nearer file that precedes the resolved one, a nearer package
//     directory, and an automatic type directive; rewrite the manifest the
//     resolution read; delete a member; point a package link at an equal copy;
//     create an included folder. Each answers `moved`. A relative path answers
//     `unknown`.
//  4. After an edit that keeps the Program's imports and one that adds a missing
//     import, the new lookup is known too.
//  5. Every answer leaves the Program load count where the check left it.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler answers each question line after real checks over files on disk; the answers and the telemetry of the next check are the observed behavior.
// @evidence contracts/testing.md#independent-expectations TypeScript's documented resolution order fixes which authored path precedes another: `.ts` before `.d.ts`, the nearest node_modules first, every entry of node_modules/@types, and `include` for roots.
// @evidence contracts/testing.md#distinguishing-cases The same directory holds a path that answers `same` and one that answers `moved`, creation and deletion are separate rows, a manifest that was read is separated from one that was not, and the missing import of an edit separates the first Program's lookups from the next one's.
// @evidence contracts/testing.md#execution-ownership The Go test owns its temporary project, restores the working directory through t.Chdir and closes the projects; no launcher or watcher starts.
func TestCheckServeAnswersMembershipCandidates(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  root := t.TempDir()
  t.Chdir(root)
  project := filepath.Join(root, "project")
  at := func(names ...string) string {
    return filepath.Join(append([]string{project}, names...)...)
  }
  write := func(path, text string) {
    t.Helper()
    if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
      t.Fatal(err)
    }
    writeFile(t, path, text)
  }
  main := at("src", "main.ts")
  manifest := at("node_modules", "kept", "package.json")
  source := "// @ts-ignore\nimport \"./missing\";\nimport { near } from \"./near\";\nimport { kept } from \"kept\";\nimport { linked } from \"linked\";\nexport const total: number = near + kept + linked;\n"
  write(at("tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true,"module":"esnext","moduleResolution":"bundler","types":["*"]},"include":["src","late"],"exclude":["src/excluded"]}`)
  write(at("lint.config.json"), `{"rules":{}}`)
  write(at("node_modules", "@types", "present", "index.d.ts"), "declare const present: number;\n")
  write(manifest, `{"name":"kept","types":"index.d.ts"}`)
  write(at("node_modules", "kept", "index.d.ts"), "export declare const kept: number;\n")
  write(at("src", "near.d.ts"), "export declare const near: number;\n")
  write(at("src", "member.ts"), "export const member = 1;\n")
  write(at("src", "excluded", "present.ts"), "export const present = 1;\n")
  link := at("node_modules", "linked")
  for _, copied := range []string{"one", "two"} {
    write(at("store", copied, "package.json"), `{"name":"linked","types":"index.d.ts"}`)
    write(at("store", copied, "index.d.ts"), "export declare const linked: number;\n")
  }
  linkWorkspaceDirectory(t, link, at("store", "one"))
  relink := func(target string) {
    t.Helper()
    if err := os.Remove(link); err != nil {
      t.Fatal(err)
    }
    linkWorkspaceDirectory(t, link, target)
  }
  write(main, source)

  base, err := parseSubcommandFlagsWithIO("check-serve", nil, &bytes.Buffer{}, &bytes.Buffer{})
  if err != nil {
    t.Fatal(err)
  }
  projects := newCheckServeProjects(base, root)
  defer projects.close()
  argv := []string{"--cwd", project, "--tsconfig", at("tsconfig.json")}
  request := func(req serveCheckRequest) serveCheckResponse {
    t.Helper()
    req.Project = argv
    line, err := json.Marshal(req)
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
    return reply
  }
  expect := func(label, want string, paths ...string) {
    t.Helper()
    if reply := request(serveCheckRequest{Candidates: paths}); reply.Membership != want {
      t.Errorf("%s: answered %q, want %q (%s)", label, reply.Membership, want, reply.Stderr)
    }
  }

  // 1. No Program yet.
  expect("before a check", membershipUnknown, at("src", "new.ts"))
  first := request(serveCheckRequest{})
  if first.Status != 0 || first.Telemetry.ProgramLoads != 1 {
    t.Fatalf("the project should check clean: %#v", first)
  }

  // 2. Paths nothing selects.
  for _, path := range []string{
    at("src", "excluded", "new.ts"),
    at("scripts", "tool.ts"),
    at("scripts", "package.json"),
    at("src", "notes.txt"),
  } {
    write(path, "export {};\n")
    expect("created "+path, membershipSame, path)
    if err := os.Remove(path); err != nil {
      t.Fatal(err)
    }
    expect("deleted "+path, membershipSame, path)
  }
  expect("unchanged members", membershipSame, main, manifest, at("src", "near.d.ts"))

  // 3. Paths the config or a lookup selects.
  for _, row := range []struct{ label, path string }{
    {"an included source", at("src", "new.ts")},
    {"the missing import", at("src", "missing.ts")},
    {"a source before the declaration", at("src", "near.ts")},
    {"a nearer package", at("src", "node_modules", "kept", "index.d.ts")},
    {"an automatic type directive", at("node_modules", "@types", "added", "index.d.ts")},
  } {
    write(row.path, "export declare const kept: number;\n")
    expect(row.label, membershipMoved, row.path)
    expect(row.label+" among others", membershipMoved, at("scripts", "tool.ts"), row.path)
    if err := os.Remove(row.path); err != nil {
      t.Fatal(err)
    }
    for directory := filepath.Dir(row.path); ; directory = filepath.Dir(directory) {
      if os.Remove(directory) != nil {
        break
      }
    }
    expect(row.label+" removed again", membershipSame, row.path)
  }
  write(manifest, `{"name":"kept","types":"other.d.ts"}`)
  expect("a manifest resolution read", membershipMoved, manifest)
  write(manifest, `{"name":"kept","types":"index.d.ts"}`)
  expect("the manifest as it was read", membershipSame, manifest)
  member := at("src", "member.ts")
  if err := os.Remove(member); err != nil {
    t.Fatal(err)
  }
  expect("a deleted member", membershipMoved, member)
  write(member, "export const member = 1;\n")

  // A link whose new target answers every other question as the old one did.
  relink(at("store", "two"))
  expect("a package link to an equal copy", membershipMoved, link)
  relink(at("store", "one"))
  expect("the package link as it was", membershipSame, link)
  // The included folder itself did not exist, and no pattern names it.
  write(at("late", "inner.ts"), "export {};\n")
  expect("an included folder", membershipMoved, at("late"))
  if err := os.RemoveAll(at("late")); err != nil {
    t.Fatal(err)
  }
  expect("a relative path among others", membershipUnknown, main, filepath.Join("src", "new.ts"))

  // 4. Lookups of later generations.
  write(main, source+"export const later = 1;\n")
  if reply := request(serveCheckRequest{Changed: []string{main}}); reply.Telemetry.ProgramLoads != 1 || reply.Telemetry.ProgramUpdates != 1 {
    t.Fatalf("a body edit should update the Program: %#v", reply.Telemetry)
  }
  write(at("src", "missing.ts"), "export {};\n")
  expect("the first lookup after an update", membershipMoved, at("src", "missing.ts"))
  if err := os.Remove(at("src", "missing.ts")); err != nil {
    t.Fatal(err)
  }
  outside := at("generated", "late.ts")
  write(outside, "export {};\n")
  expect("a path nothing imports yet", membershipSame, outside)
  if err := os.RemoveAll(filepath.Dir(outside)); err != nil {
    t.Fatal(err)
  }
  write(main, source+"// @ts-ignore\nimport \"../generated/late\";\n")
  second := request(serveCheckRequest{Changed: []string{main}})
  write(outside, "export {};\n")
  expect("the edit's missing import", membershipMoved, outside)

  // 5. Questions loaded nothing.
  if last := request(serveCheckRequest{}); last.Telemetry.ProgramLoads != second.Telemetry.ProgramLoads || last.Telemetry.ProgramUpdates != second.Telemetry.ProgramUpdates {
    t.Fatalf("a question moved the Program: %#v after %#v", last.Telemetry, second.Telemetry)
  }
}
