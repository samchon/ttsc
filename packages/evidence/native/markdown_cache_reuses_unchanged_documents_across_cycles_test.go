package evidence

import (
  "path/filepath"
  "reflect"
  "testing"
)

/**
 * Verifies unchanged Markdown documents reuse parsed inventories across cycles.
 *
 * `scanMarkdownInventory` runs two full Goldmark parses and section digests per
 * file. Reusing the immutable inventory by address and SHA-256 content digest
 * eliminates repeated Markdown parsing on unrelated TypeScript watch edits
 * while keeping raw host reads observed and invalidating on any content edit.
 *
 *  1. Read two Markdown files through markdownCapture in cycle one.
 *  2. Read the same unchanged files in a fresh markdownCapture in cycle two and
 *     assert identical inventory pointers while ProjectInputReader still sees
 *     each raw ReadFile.
 *  3. Apply a same-length edit to one file and verify only that file reparses
 *     with updated units, and that distinct address displays stay separate.
 *
 * @evidence contracts/testing.md#behavioral-verification Two fresh markdownCapture instances read docs/spec.md and docs/other.md through markdownCaptureReader; unchanged cycle two must return identical *artifactInventory pointers while incrementing ReadFile counts, editing docs/spec.md to a same-length heading must return a different *artifactInventory with the new anchor while docs/other.md keeps its pointer, and scanning identical bytes under a second address display must return a distinct inventory with that display.
 * @evidence contracts/testing.md#independent-expectations Cross-cycle reuse must follow content and address identity: raw reads stay observable through ProjectInputReader, unchanged bytes reuse the immutable parsed inventory, and any byte edit (even same-length) must invalidate immediately.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged cycle two (pointer equality) contrasts with same-length replacement in cycle three (pointer inequality and new anchor target), alongside an unedited sibling document and a second address display for equal bytes. The relative path, the display and the key of an address move one at a time.
 * @evidence contracts/testing.md#execution-ownership TestMarkdownCacheReusesUnchangedDocumentsAcrossCycles is a Go unit entry in packages/evidence/native using files in memory and markdownCapture directly without spawning a product host or subprocess.
 */
func TestMarkdownCacheReusesUnchangedDocumentsAcrossCycles(t *testing.T) {
  root, reader := newMarkdownCapture(map[string]string{
    "docs/spec.md":  "## Alpha Rule {#alpha}\nOriginal body.\n",
    "docs/other.md": "## Other Rule {#other}\nStable body.\n",
  })
  specPath := filepath.Join(root, "docs", "spec.md")
  otherPath := filepath.Join(root, "docs", "other.md")
  base := resolvePopulationBase(root, "")
  inputs := evidenceInputReader{host: reader}
  specAddr := base.addressOf("docs/spec.md")
  otherAddr := base.addressOf("docs/other.md")

  // Cycle 1: cold parse with one shared markdownInventoryCache across cycles.
  sharedCache := newMarkdownInventoryCache()
  firstCapture := &markdownCapture{inputs: inputs, cache: sharedCache}
  specFirst, err := firstCapture.read(specAddr, specPath)
  if err != nil {
    t.Fatalf("cycle 1 spec read failed: %v", err)
  }
  otherFirst, err := firstCapture.read(otherAddr, otherPath)
  if err != nil {
    t.Fatalf("cycle 1 other read failed: %v", err)
  }

  // Cycle 2: fresh capture, unchanged bytes -> cache hit while ReadFile still runs.
  secondCapture := &markdownCapture{inputs: inputs, cache: sharedCache}
  specSecond, err := secondCapture.read(specAddr, specPath)
  if err != nil {
    t.Fatalf("cycle 2 spec read failed: %v", err)
  }
  otherSecond, err := secondCapture.read(otherAddr, otherPath)
  if err != nil {
    t.Fatalf("cycle 2 other read failed: %v", err)
  }
  if specSecond != specFirst {
    t.Fatal("unchanged docs/spec.md was reparsed instead of reusing cached inventory")
  }
  if otherSecond != otherFirst {
    t.Fatal("unchanged docs/other.md was reparsed instead of reusing cached inventory")
  }
  if reader.reads[specPath] != 2 || reader.reads[otherPath] != 2 {
    t.Fatalf("expected host reader to observe both cycles, got spec=%d other=%d", reader.reads[specPath], reader.reads[otherPath])
  }

  // Cycle 3: same-length edit on docs/spec.md must invalidate only spec.md.
  reader.edit("docs/spec.md", "## Bravo Rule {#bravo}\nOriginal body.\n")
  thirdCapture := &markdownCapture{inputs: inputs, cache: sharedCache}
  specThird, err := thirdCapture.read(specAddr, specPath)
  if err != nil {
    t.Fatalf("cycle 3 spec read failed: %v", err)
  }
  otherThird, err := thirdCapture.read(otherAddr, otherPath)
  if err != nil {
    t.Fatalf("cycle 3 other read failed: %v", err)
  }
  if specThird == specFirst {
    t.Fatal("edited docs/spec.md reused stale cached inventory")
  }
  if otherThird != otherFirst {
    t.Fatal("unchanged docs/other.md missed after editing docs/spec.md")
  }
  foundBravo := false
  for _, unit := range specThird.Units {
    if unit.Target == "docs/spec.md#bravo" {
      foundBravo = true
    }
  }
  if !foundBravo {
    t.Fatalf("edited docs/spec.md did not materialize updated heading unit: %+v", specThird.Units)
  }

  // Distinct display/address for equal bytes must not collide.
  altBase := populationBase{Absolute: filepath.Join(root, "docs"), Display: "../shared"}
  altAddr := altBase.addressOf("other.md")
  altCapture := &markdownCapture{inputs: inputs, cache: sharedCache}
  altInventory, err := altCapture.read(altAddr, otherPath)
  if err != nil {
    t.Fatalf("alternate address read failed: %v", err)
  }
  if altInventory == otherFirst || altInventory.Path != "../shared/other.md" {
    t.Fatalf("alternate address reused wrong inventory: path=%q same=%v", altInventory.Path, altInventory == otherFirst)
  }

  // Each part of an address shows in the inventory, so each belongs to the key.
  const content = "## Same Rule {#same}\nEqual body.\n"
  cache := newMarkdownInventoryCache()
  for _, address := range []artifactAddress{
    {Relative: "docs/a.md", Display: "docs/a.md", Key: "docs/a.md"},
    {Relative: "a.md", Display: "docs/a.md", Key: "docs/a.md"},
    {Relative: "docs/a.md", Display: "../docs/a.md", Key: "docs/a.md"},
    {Relative: "docs/a.md", Display: "docs/a.md", Key: "linked/a.md"},
  } {
    if fresh, _ := scanMarkdownInventory(address, content); !reflect.DeepEqual(cache.scan(address, []byte(content)), fresh) {
      t.Errorf("%+v was answered with the inventory of another address", address)
    }
  }
}
