package evidence

import (
  "testing"
)

/**
 * Verifies the loader reports the same digest the native side computes for the
 * same set.
 *
 * This is the one part of the cache that fails in total silence. The two halves
 * hash in different languages — Go over the bytes it read, Node over the bytes
 * it read — and if they ever disagree, every lookup misses, every cycle spawns,
 * and every result stays correct. Nothing goes red; the feature simply stops
 * existing, and no test of either half alone would notice.
 *
 * It runs the real bridge rather than a stand-in, because a stand-in would be
 * this repository agreeing with itself about a composition question only the
 * two real implementations can settle.
 *
 *  1. Parse a two-file set through the actual Node bridge.
 *  2. Compose the same set's digest natively.
 *  3. Assert the two agree and are not empty.
 *  4. Assert the documentation and digest of every declaration crossed too.
 *
 * @evidence contracts/testing.md#behavioral-verification normalizePrismaSet returns one parsed set matching the nonempty native digest. Its three models and their fields carry nonempty digests, and Extra keeps its two-line comment and its field's comment byte for byte.
 * @evidence contracts/testing.md#independent-expectations Node and native hashing are separate implementations of the source-set framing; equality proves interoperability, not correctness against a third oracle. The comment text is authored in the fixture.
 * @evidence contracts/testing.md#distinguishing-cases A readable two-file set (so the path-plus-hash framing and file order matter). TestPrismaBridgeRejectsAnInvalidSchemaWithItsLocation owns the rejected set, and test-evidence's loader cases own the unreadable one.
 * @evidence contracts/testing.md#execution-ownership TestPrismaBridgeReportsTheNativeDigest is a Go unit entry of package evidence, run by go test in the package process. It calls the loader functions it names and, through them, the Node parser or normalizer child that the built lib/internal loader provides; it starts no ttsc check, lint sidecar or installed consumer.
 */
func TestPrismaBridgeReportsTheNativeDigest(t *testing.T) {
  sources := []string{"prisma/schema.prisma", "prisma/seller.prisma"}
  root := prismaBridgeRoot(t, map[string]string{
    sources[0]: prismaBridgeSchema,
    sources[1]: "/// An extra row.\n/// @evidence docs/spec.md#extra It is stored here.\nmodel Extra {\n  /// The row's identity.\n  id String @id @db.Uuid\n}\n",
  })
  result, err := normalizePrismaSet(root, sources)
  if err != nil {
    t.Fatalf("the bridge must run: %v", err)
  }
  if len(result.Documents) != 1 {
    t.Fatalf("expected one parsed set, got %d (%v)", len(result.Documents), result.Problems)
  }
  native := prismaContentDigest(root, sources)
  if native == "" {
    t.Fatal("the native side must hash a readable set")
  }
  if result.Documents[0].Digest != native {
    t.Fatalf(
      "the bridge and the native side must compose the same key\n  bridge: %q\n  native: %q",
      result.Documents[0].Digest,
      native,
    )
  }
  models := map[string]prismaModel{}
  for _, model := range result.Documents[0].Models {
    models[model.Name] = model
    if model.Digest == "" {
      t.Errorf("model %s crossed the bridge without its digest", model.Name)
    }
    for _, field := range model.Fields {
      if field.Digest == "" {
        t.Errorf("field %s.%s crossed the bridge without its digest", model.Name, field.Name)
      }
    }
  }
  extra := models["Extra"]
  if len(models) != 3 || extra.Documentation != "An extra row.\n@evidence docs/spec.md#extra It is stored here." ||
    len(extra.Fields) != 1 || extra.Fields[0].Documentation != "The row's identity." {
    t.Fatalf("documentation must cross the bridge unchanged: %#v", result.Documents[0].Models)
  }
}
