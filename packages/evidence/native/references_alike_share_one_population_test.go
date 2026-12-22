package evidence

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
)

/**
 * Verifies references that select the same TypeScript modules gather them once
 * and still answer for themselves.
 *
 * Every claim over a shared package, root or folder once listed its files and
 * walked its exports again, so an evaluation cost claims times population.
 *
 * 1. Let three claims select one package, one root and one folder, each with a
 *    symbol kind of its own.
 * 2. Count the listings of the package and of the root during one Check.
 * 3. Require each claim to owe exactly the units of its own kind.
 * 4. Ask one loader twice and compare the units it hands out.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs with a reader that counts directory listings, and materializeEntryUnits is asked twice over one loader. One listing serves three references, the units are the same objects, and the selections differ.
 * @evidence contracts/testing.md#independent-expectations The fixture declares one type, one property and one function per population, so each claim owes three units: one per reference. One population needs one listing.
 * @evidence contracts/testing.md#distinguishing-cases Three symbol kinds over the same modules must not leak into each other. Two glob sets below one root stay separate populations with a listing each, packages installed below the package are never listed, and a second loader starts afresh.
 * @evidence contracts/testing.md#execution-ownership TestReferencesAlikeShareOnePopulation is a Go unit entry in the native test process over t.TempDir. It counts work instead of time.
 */
func TestReferencesAlikeShareOnePopulation(t *testing.T) {
  inputs := newRefusingInputs("")
  g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}, host: inputs}
  claims := []string{}
  for _, symbol := range []string{"type", "property", "function"} {
    claims = append(claims, `{"name":"`+symbol+`","type":"typescript","files":["src/*.ts"],"symbol":"function","reference":[
      {"type":"typescript","package":"sdk","files":["lib/*.ts"],"symbol":"`+symbol+`"},
      {"type":"typescript","root":"api","files":["*.ts"],"symbol":"`+symbol+`"},
      {"type":"typescript","files":["local/*.ts"],"symbol":"`+symbol+`"}
    ]}`)
  }
  g.options = json.RawMessage(`{"claims":[` + strings.Join(claims, ",") + `]}`)
  module := func(name string) string {
    return "export interface " + name + "Type { " + name + "Property: string }\nexport declare function " + name + "Function(): void;\n"
  }
  g.write("node_modules/sdk/package.json", `{"types":"./lib/index.d.ts"}`)
  g.write("node_modules/sdk/lib/index.d.ts", module("Sdk"))
  g.write("node_modules/sdk/node_modules/nested/index.d.ts", module("Nested"))
  g.write("api/index.ts", module("Api"))
  g.source("local/index.ts", module("Local"))
  g.source("src/run.ts", "export function run(): void {}\n")

  reporter, _ := g.check()
  if len(reporter.messages) != 9 {
    t.Fatalf("three claims over three populations of one unit each owe 9 units, got %q", reporter.messages)
  }
  for _, owed := range []struct{ claim, suffix string }{
    {"type", "Type'"}, {"property", "Property'"}, {"function", "Function'"},
  } {
    for _, population := range []string{"Sdk", "Api", "Local"} {
      found := 0
      for _, message := range reporter.messages {
        if strings.Contains(message, "('"+owed.claim+"')") && strings.Contains(message, population+owed.suffix) {
          found++
        }
      }
      if found != 1 {
        t.Errorf("claim '%s' owes %d units of %s, want 1\n%s", owed.claim, found, population, strings.Join(reporter.messages, "\n"))
      }
    }
  }
  for directory, want := range map[string]int{"node_modules/sdk/lib": 1, "api": 1, "node_modules/sdk/node_modules": 0} {
    listed := 0
    for name, count := range inputs.listings {
      if strings.HasSuffix(name, "/"+directory) {
        listed += count
      }
    }
    if listed != want {
      t.Errorf("'%s' was listed %d times, want %d", directory, listed, want)
    }
  }

  loader := newTypeScriptLoader(g.root, nil)
  entries := []string{"api/index.ts"}
  types := materializeEntryUnits(loader, entries, symbolSet{"type": true})
  functions := materializeEntryUnits(loader, entries, symbolSet{"function": true})
  if len(types.Units) != 1 || len(functions.Units) != 1 || types.Units[0].Symbol != "type" || functions.Units[0].Symbol != "function" {
    t.Fatalf("one selection leaked into the other: %+v and %+v", types.Units, functions.Units)
  }
  if len(types.Reached) == 0 || types.Reached[0] != functions.Reached[0] || types.Code != functions.Code {
    t.Error("the second selection walked the entry again")
  }
  if again := materializeEntryUnits(newTypeScriptLoader(g.root, nil), entries, symbolSet{"type": true}); again.Reached[0] == types.Reached[0] {
    t.Error("another evaluation received the units of the first")
  }

  base := resolvePopulationBase(g.root, "api")
  globs := func(pattern string) globSet {
    set, err := newGlobSet([]string{pattern})
    if err != nil {
      t.Fatal(err)
    }
    return set
  }
  all := loader.rootedEntries(base, base.Absolute, globs("*.ts"))
  if loader.rootedEntries(base, base.Absolute, globs("*.ts")) != all {
    t.Error("one root under equal globs was gathered twice")
  }
  if none := loader.rootedEntries(base, base.Absolute, globs("other/*.ts")); none == all || len(none.paths) != 0 || len(all.paths) != 1 {
    t.Errorf("two glob sets shared one population: %q and %q", all.paths, none.paths)
  }

  // One text under another name, folder identity or grammar is another file.
  const text = "export type Value = string;\n"
  cache := newDiskTypeScriptInventoryCache()
  scan := func(kind shimcore.ScriptKind, display, identity, content string) *artifactInventory {
    return cache.parseAndScan("/repo/a.ts", kind, display, identity, []byte(content))
  }
  first := scan(shimcore.ScriptKindTS, "a.ts", "a.ts", text)
  if scan(shimcore.ScriptKindTS, "a.ts", "a.ts", text) != first {
    t.Error("an unchanged file was scanned again")
  }
  for name, other := range map[string]*artifactInventory{
    "display":  scan(shimcore.ScriptKindTS, "../a.ts", "a.ts", text),
    "identity": scan(shimcore.ScriptKindTS, "a.ts", "real/a.ts", text),
    "kind":     scan(shimcore.ScriptKindTSX, "a.ts", "a.ts", text),
    "content":  scan(shimcore.ScriptKindTS, "a.ts", "a.ts", text+"\n"),
  } {
    if other == first {
      t.Errorf("another %s received the scan of the first", name)
    }
  }
}
