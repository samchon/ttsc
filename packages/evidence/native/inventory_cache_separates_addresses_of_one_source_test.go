package evidence

import (
  "reflect"
  "strings"
  "testing"
)

/**
 * Verifies one file addressed through two roots keeps two inventories of one
 * scan.
 *
 * A unit identity carries the address it was materialized under, so the same
 * physical file selected by two differently rooted populations is two
 * inventories. Keying the cache by the source alone would hand the second
 * population the first one's addresses, and walking the tree for each address
 * makes every edit of such a file cost twice.
 *
 *  1. Take one parsed source under two addresses, the second time under the
 *     project's other separators.
 *  2. Require two inventories, each equal to a scan of its own address.
 *  3. Require one walk, also after the next cycle and for a third address.
 *  4. Require another walk for an edited source.
 *
 * @evidence contracts/testing.md#behavioral-verification newTypeScriptInventoryCache().scanForProject answers for one parsed source under the default base, under a base `Absolute /repo/api, Display ../api` and under a third address. Each answer is compared whole with scanTypeScriptInventoryAt, and the walk counter of the cache must stay at one.
 * @evidence contracts/testing.md#independent-expectations The expected inventory is a direct scan of the second address, which no part of the readdressing took part in. The identity contract demands distinct inventories, and one tree needs one walk.
 * @evidence contracts/testing.md#distinguishing-cases The source holds nested and merged units, a citation with a review, a constant whose block has several hosts, a withdrawn declaration and a tag no parser reads, so every record that names an address or a path occurs. A changed separator must not lose the scan, and an edited source must not be served from the old one.
 * @evidence contracts/testing.md#execution-ownership TestInventoryCacheSeparatesAddressesOfOneSource is a Go unit entry in the native test process; it parses in-memory TypeScript through the shim parser and drives the cache directly, with no filesystem, consumer install or product host.
 */
func TestInventoryCacheSeparatesAddressesOfOneSource(t *testing.T) {
  const content = `/**
 * @evidence docs/rules.md#one The contract follows the rule.
 * @evidenceReview docs/rules.md#one #0123456789ab Read against the rule.
 */
export interface IContract {
  /** @evidenceExclude docs/rules.md#two Not part of a contract. */
  charge(): void;
}
export namespace IContract {
  /** @internal */
  export type Hidden = string;
}
// @evidence docs/rules.md#four Nothing reads this line.
/** @evidence docs/rules.md#three The default follows the rule. */
export const create = () => ({}), other = 1;
`
  cache := newTypeScriptInventoryCache()
  file := parseTestSource(t, "/repo/src/contracts.ts", content)
  address := populationBase{Default: true}.addressOf("src/contracts.ts")
  rootedAddress := populationBase{Absolute: "/repo/api", Display: "../api"}.addressOf("src/contracts.ts")

  local := cache.scanForProject(`D:\repo`, address, file)
  rooted := cache.scanForProject("D:/repo", rootedAddress, file)
  if local == rooted || local.Address == rooted.Address {
    t.Fatalf("two addresses of one source share an inventory of %q", local.Address)
  }
  if len(local.Units) < 4 || len(local.Declarations) != 3 || len(local.Reviews) != 1 || len(local.Unreadable) != 1 {
    targets := []string{}
    for _, declaration := range local.Declarations {
      targets = append(targets, declaration.Target)
    }
    t.Fatalf("the source lost a kind of record: %d units, declarations of %q, %d reviews, unreadable tags %q", len(local.Units), targets, len(local.Reviews), local.Unreadable)
  }
  if !strings.Contains(rooted.Unreadable[0], " at ../api/src/contracts.ts:") {
    t.Fatalf("the unreadable tag is reported elsewhere: %s", rooted.Unreadable[0])
  }
  if !reflect.DeepEqual(rooted, scanTypeScriptInventoryAt(rootedAddress, file)) {
    t.Fatal("the second address differs from a scan of its own")
  }

  cache.beginProjectCycle(`D:\repo`)
  third := typeScriptModuleAddress("src/contracts.ts", "packages/contracts.ts")
  if !reflect.DeepEqual(cache.scanForProject("D:/repo", third, file), scanTypeScriptInventoryAt(third, file)) {
    t.Fatal("an address of the next cycle differs from a scan of its own")
  }
  if cache.scanForProject("D:/repo", address, file) != local {
    t.Fatal("the next cycle lost an inventory")
  }
  if walks := cache.scans.Load(); walks != 1 {
    t.Fatalf("one source was walked %d times", walks)
  }

  edited := parseTestSource(t, "/repo/src/contracts.ts", "export interface IEdited {}\n")
  if units := cache.scanForProject("D:/repo", rootedAddress, edited).Units; len(units) != 1 || units[0].Target != "IEdited" || cache.scans.Load() != 2 {
    t.Fatalf("the edited source has %d units after %d walks", len(units), cache.scans.Load())
  }
}
