package evidence

import "testing"

/**
 * Verifies the fingerprint of a scope depends on its members and not on the
 * order they were read in.
 *
 * Two headings of one title share a target. If the reading order decided
 * between them, a review would expire although nobody edited the document.
 *
 * 1. Compose a scope whose members share a target, and some of them the symbol.
 * 2. Compose it again from the reversed list and compare.
 * 3. Change one member, and let two members be the parents of each other.
 *
 * @evidence contracts/testing.md#behavioral-verification newScopeIndex answers with the fingerprint of the root over hand-made units.
 * @evidence contracts/testing.md#independent-expectations The same members must compose the same value, and another digest another value. Both follow from the purpose of a fingerprint.
 * @evidence contracts/testing.md#distinguishing-cases The members differ by symbol alone and by digest alone, which are the two ties a target leaves. A cycle of parents must end with both units counted once.
 * @evidence contracts/testing.md#execution-ownership TestAScopeFingerprintDependsOnItsMembersAlone is a Go unit entry without files.
 */
func TestAScopeFingerprintDependsOnItsMembersAlone(t *testing.T) {
  member := func(id, parent, target, symbol, digest string) *evidenceUnit {
    return &evidenceUnit{ID: id, ParentID: parent, Type: artifactMarkdown, Target: target, Symbol: symbol, Digest: digest}
  }
  root := member("root", "", "spec.md", "file", "0")
  second, third, fourth := member("b", "root", "spec.md#same", "h2", "1"), member("c", "root", "spec.md#same", "h2", "2"), member("d", "root", "spec.md#same", "h3", "1")
  forward := newScopeIndex([]*evidenceUnit{root, second, third, fourth}).fingerprint("root")
  if backward := newScopeIndex([]*evidenceUnit{fourth, third, second, root}).fingerprint("root"); backward != forward {
    t.Errorf("the reading order moved %q to %q", forward, backward)
  }
  edited := member("d", "root", "spec.md#same", "h3", "3")
  if moved := newScopeIndex([]*evidenceUnit{root, second, third, edited}).fingerprint("root"); moved == forward {
    t.Errorf("an edited member kept %q", moved)
  }

  left, right := member("left", "right", "spec.md#left", "h2", "1"), member("right", "left", "spec.md#right", "h2", "2")
  circle := newScopeIndex([]*evidenceUnit{left, right})
  if circle.fingerprint("left") != circle.fingerprint("right") {
    t.Error("two units that contain each other are not one scope")
  }
}
