package evidence

import (
  "sort"
  "strings"
  "testing"
)

/**
 * Verifies that a name of a barrel is looked for only where it is offered, and
 * once in each module.
 *
 * A barrel entered every module it stars for each of its names, and only the
 * outermost answer was kept, so two routes to one module walked it twice.
 *
 * 1. Let a barrel star two routes to one module and an unrelated module.
 * 2. Resolve a name of each and list the modules that kept an answer.
 * 3. Resolve a name through a cycle from both of its modules.
 *
 * @evidence contracts/testing.md#behavioral-verification typeScriptExportResolver.resolve runs over disk modules held in memory, and the test reads the answers the resolver kept. A module that was entered without need, or an inner answer that was dropped, changes that list.
 * @evidence contracts/testing.md#independent-expectations The fixture declares which modules lie on a route to each name: four for the shared one, two for the plain one. Each name has one declaration.
 * @evidence contracts/testing.md#distinguishing-cases The module that offers another name must stay out of each list. In the cycle, the inner module is cut short during the first walk, so an answer kept there would lose the declaration that the second walk must find.
 * @evidence contracts/testing.md#execution-ownership TestABarrelAsksOnlyTheModulesThatOfferAName is a Go unit entry in the native test process over files in memory. It counts work instead of time.
 */
func TestABarrelAsksOnlyTheModulesThatOfferAName(t *testing.T) {
  g := newResidentGraph(t)
  g.write("api/index.ts", "export * from './left';\nexport * from './right';\nexport * from './plain';\n")
  g.write("api/left.ts", "export * from './shared';\n")
  g.write("api/right.ts", "export * from './shared';\n")
  g.write("api/shared.ts", "export interface Shared {}\n")
  g.write("api/plain.ts", "export interface Plain {}\n")
  g.write("cycle/outer.ts", "export * from './inner';\nexport * from './value';\n")
  g.write("cycle/inner.ts", "export * from './outer';\n")
  g.write("cycle/value.ts", "export interface Value {}\n")

  resolver := newTypeScriptExportResolver(
    newTypeScriptLoader(g.root, nil, g.reader()),
    []string{"api/index.ts", "cycle/outer.ts"},
  )
  for _, row := range []struct{ entry, name, declared, kept string }{
    {"api/index.ts", "Shared", "api/shared.ts", "api/index.ts api/left.ts api/right.ts api/shared.ts"},
    {"api/index.ts", "Plain", "api/plain.ts", "api/index.ts api/plain.ts"},
    {"cycle/outer.ts", "Value", "cycle/value.ts", "cycle/outer.ts cycle/value.ts"},
    {"cycle/inner.ts", "Value", "cycle/value.ts", "cycle/inner.ts cycle/outer.ts cycle/value.ts"},
  } {
    found := resolver.resolve(row.entry, row.name)
    if len(found) != 1 || found[0].Path != row.declared || found[0].Local != row.name {
      t.Errorf("'%s' of %s resolved to %+v, want its one declaration in %s", row.name, row.entry, found, row.declared)
    }
    kept := []string{}
    for key := range resolver.bindings {
      if key.target == row.name {
        kept = append(kept, key.path)
      }
    }
    sort.Strings(kept)
    if got := strings.Join(kept, " "); got != row.kept {
      t.Errorf("'%s' of %s was answered in [%s], want [%s]", row.name, row.entry, got, row.kept)
    }
  }
}
