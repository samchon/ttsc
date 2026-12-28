package utility

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "strings"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// buildServeChains names the chain that transformed each source of the last
// emit, by the source's base name. The emitter may transform files in parallel.
var (
  buildServeChains     = map[string]string{}
  buildServeChainsLock sync.Mutex
)

// buildServeChainProbe records the project whose chain it serves for each
// source and reports the document it read beside that project's config.
type buildServeChainProbe struct{}

func (buildServeChainProbe) EmitTransform(ctx driver.PluginContext) (driver.PluginTransform, error) {
  file := filepath.Join(ctx.Cwd, "data.json")
  text, err := os.ReadFile(file)
  if err != nil {
    return nil, err
  }
  sum := sha256.Sum256(text)
  hash := hex.EncodeToString(sum[:])
  ctx.ReportHostInputHash(file, &hash)
  label, _ := ctx.Entry.Config["label"].(string)
  return func(_ *shimprinter.EmitContext, source *shimast.SourceFile) *shimast.SourceFile {
    buildServeChainsLock.Lock()
    defer buildServeChainsLock.Unlock()
    buildServeChains[filepath.Base(string(source.FileName()))] = label
    return source
  }, nil
}

// TestBuildServeFollowsItsPlanFile verifies that a resident build reads its
// file transform plan again for each emit and says which files its plugins read.
//
// The launcher keeps one plan file for a chain and rewrites it when a source
// joins the Program (samchon/ttsc#2427). A host that kept the first plan would
// refuse the source forever, or give it another project's transforms.
//
//  1. Emit two projects' sources, each through its own chain, and require the
//     hash of both documents the plugins read.
//     Break the plan file, and require a reply that says so and no emit.
//  2. Import a source the plan does not name: nothing is written, and the reply
//     names the source.
//  3. Name it in the plan and ask again: the same Program emits it through its
//     owner's chain.
//  4. Check a project with check-serve and require the absent file its plugin
//     looked for.
//
// @evidence contracts/testing.md#behavioral-verification The real host state emits to disk with linked plugins, and the plan file is rewritten between its requests.
// @evidence contracts/testing.md#independent-expectations Each source's chain and each document's hash follow from the authored layout.
// @evidence contracts/testing.md#distinguishing-cases A covered, an uncovered and a repaired plan; a present and an absent input; an emit and a check.
// @evidence contracts/testing.md#execution-ownership The Go utility unit owns the temporary projects, the plan its environment names and the host states it closes.
func TestBuildServeFollowsItsPlanFile(t *testing.T) {
  root := t.TempDir()
  at := func(parts ...string) string { return filepath.Join(append([]string{root}, parts...)...) }
  config := `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"target":"es2020","module":"commonjs","outDir":"dist"},"include":["src"]}`
  writeCheckServeFile(t, at("tsconfig.json"), config)
  writeCheckServeFile(t, at("data.json"), "root")
  writeCheckServeFile(t, at("lib", "tsconfig.json"), config)
  writeCheckServeFile(t, at("lib", "data.json"), "lib")
  writeCheckServeFile(t, at("lib", "a.ts"), "export const a = 1;\n")
  writeCheckServeFile(t, at("lib", "b.ts"), "export const b = 1;\n")
  writeCheckServeFile(t, at("src", "main.ts"), "export { a } from \"../lib/a\";\n")

  plan := filepath.Join(t.TempDir(), "plan.json")
  assign := func(sources ...string) {
    t.Helper()
    text, err := json.Marshal(map[string]any{
      "projects": []any{
        map[string]any{"cwd": root, "tsconfig": at("tsconfig.json"), "sources": []string{}},
        map[string]any{"cwd": at("lib"), "tsconfig": at("lib", "tsconfig.json"), "sources": sources},
      },
      "entries":       []int{0, 1},
      "registrations": []int{4, 4},
      "default":       0,
      "unowned":       []string{at("src", "main.ts")},
    })
    if err != nil {
      t.Fatal(err)
    }
    writeCheckServeFile(t, plan, string(text))
  }
  assign(at("lib", "a.ts"))
  t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", plan)
  base, ok := parseHostOptions("build-serve", []string{"--cwd", root, "--plugins-json",
    `[{"name":"probe","stage":"transform","config":{"label":"root"}},{"name":"probe","stage":"transform","config":{"label":"lib"}}]`}, nil, nil)
  if !ok {
    t.Fatal("build-serve options rejected")
  }
  state := &checkServeState{command: "build-serve", base: base}
  defer state.close()
  ask := func(request checkServeRequest) checkServeResponse {
    buildServeChains = map[string]string{}
    return serveCheckLine(t, state, request)
  }

  first := ask(checkServeRequest{})
  if first.Status != 0 || !maps.Equal(buildServeChains, map[string]string{"main.ts": "root", "a.ts": "lib"}) {
    t.Fatalf("first emit = %#v, chains %v", first, buildServeChains)
  }
  for file, text := range map[string]string{at("data.json"): "root", at("lib", "data.json"): "lib"} {
    sum := sha256.Sum256([]byte(text))
    hash := first.HostInputHashes[file]
    if !reportsFile(first.HostInputs, file) || hash == nil || *hash != hex.EncodeToString(sum[:]) {
      t.Errorf("%s is not reported with its hash: %v, %v", file, first.HostInputs, hash)
    }
  }

  writeCheckServeFile(t, plan, "{")
  if broken := ask(checkServeRequest{}); broken.Status != 2 || !strings.Contains(broken.Stderr, "ttsc utility: ttsc driver: invalid TTSC_LINKED_TRANSFORM_PROJECTS") ||
    broken.Telemetry.ProgramLoads != first.Telemetry.ProgramLoads || len(buildServeChains) != 0 {
    t.Errorf("a broken plan = %#v, chains %v", broken, buildServeChains)
  }
  assign(at("lib", "a.ts"))

  main := at("src", "main.ts")
  writeCheckServeFile(t, main, "export { a } from \"../lib/a\";\nexport { b } from \"../lib/b\";\n")
  refused := ask(checkServeRequest{Changed: []string{main}, Complete: true})
  if refused.Status == 0 || !strings.Contains(refused.Stderr, "does not cover") ||
    !reportsFile(refused.ProgramFiles, at("lib", "b.ts")) || len(buildServeChains) != 0 {
    t.Fatalf("an uncovered source = %#v, chains %v", refused, buildServeChains)
  }
  if _, err := os.Stat(at("dist", "lib", "b.js")); !os.IsNotExist(err) {
    t.Fatalf("an uncovered source was written: %v", err)
  }

  assign(at("lib", "a.ts"), at("lib", "b.ts"))
  repaired := ask(checkServeRequest{})
  if repaired.Status != 0 || repaired.Telemetry.ProgramLoads != refused.Telemetry.ProgramLoads ||
    !maps.Equal(buildServeChains, map[string]string{"main.ts": "root", "a.ts": "lib", "b.ts": "lib"}) {
    t.Fatalf("repaired emit = %#v, chains %v", repaired, buildServeChains)
  }
  if _, err := os.Stat(at("dist", "lib", "b.js")); err != nil {
    t.Fatal(err)
  }

  t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", "")
  checked := writeCheckServeProject(t, "export const value = 1;\n")
  base, ok = parseHostOptions("check-serve", []string{"--cwd", checked, "--plugins-json", `[{"name":"checking","stage":"transform"}]`}, nil, nil)
  if !ok {
    t.Fatal("check-serve options rejected")
  }
  base.noEmit = true
  check := &checkServeState{command: "check-serve", base: base}
  defer check.close()
  answer := serveCheckLine(t, check, checkServeRequest{})
  missing := filepath.Join(checked, "probe.json")
  if hash, known := answer.HostInputHashes[missing]; !known || hash != nil || !reportsFile(answer.HostInputs, missing) {
    t.Fatalf("the absent input is not reported: %#v", answer)
  }
}
