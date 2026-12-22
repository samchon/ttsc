package evidence

import "testing"

/**
 * Verifies the set digest answers for the whole set and for nothing else.
 *
 * A schema folder is parsed as a unit, so reuse is only sound when the key
 * covers every input to that parse. A key that hashed files independently or
 * ignored their paths would hit on a schema that no longer means what it did.
 * One that named the project's place would miss in every other checkout, and
 * one of a partly readable set would describe a parse that never happened.
 *
 *  1. Digest a two-file set in two projects, and require one key.
 *  2. Change one byte, add a file and rename one, and require another key.
 *  3. Name a file that does not exist, and require none.
 *
 * @evidence contracts/testing.md#behavioral-verification prismaContentDigest gives equal bytes under equal names one nonempty key in two roots, another key after each change and an empty one for an absent member.
 * @evidence contracts/testing.md#independent-expectations Each row states whether its set is the first one, and no digest is written down.
 * @evidence contracts/testing.md#distinguishing-cases The edit keeps the length, the added file keeps both others and the renamed file keeps its bytes, so each change is visible in one part of the key only.
 * @evidence contracts/testing.md#execution-ownership TestPrismaDigestCoversTheWholeSet is a Go unit entry that calls the digest in the native test process over files in memory.
 */
func TestPrismaDigestCoversTheWholeSet(t *testing.T) {
  const first, second = "model A {\n  id String @id\n}\n", "model B {\n  id String @id\n}\n"
  digest := func(files map[string]string, sources ...string) string {
    project := newMemoryProject("", files)
    return prismaContentDigest(project.root, sources, newPrismaCapture(project.inputReader()))
  }
  set := map[string]string{"prisma/a.prisma": first, "prisma/b.prisma": second}
  original := digest(set, "prisma/a.prisma", "prisma/b.prisma")
  if original == "" || digest(set, "prisma/a.prisma", "prisma/b.prisma") != original {
    t.Fatal("equal bytes in another project have no equal key")
  }
  for name, changed := range map[string]string{
    "an edit":        digest(map[string]string{"prisma/a.prisma": "model A {\n  ix String @id\n}\n", "prisma/b.prisma": second}, "prisma/a.prisma", "prisma/b.prisma"),
    "an added file":  digest(map[string]string{"prisma/a.prisma": first, "prisma/b.prisma": second, "prisma/c.prisma": first}, "prisma/a.prisma", "prisma/b.prisma", "prisma/c.prisma"),
    "a renamed file": digest(map[string]string{"prisma/a.prisma": first, "prisma/other.prisma": second}, "prisma/a.prisma", "prisma/other.prisma"),
  } {
    if changed == "" || changed == original {
      t.Errorf("%s left the key as it was, or none: %q", name, changed)
    }
  }
  if absent := digest(set, "prisma/a.prisma", "prisma/absent.prisma"); absent != "" {
    t.Errorf("a set with an absent member has the key %q", absent)
  }
}
