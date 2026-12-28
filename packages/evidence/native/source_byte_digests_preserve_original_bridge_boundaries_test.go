package evidence

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"
)

/**
 * Verifies the native digests hash the framing the JavaScript loaders hash.
 *
 * The two halves of the parser cache hash in different languages. If they ever
 * disagree, every lookup misses and every cycle starts Node while each result
 * stays correct, so nothing else would notice. Both halves are therefore held
 * to the one framing written out here and in the test-evidence loader cases.
 *
 *  1. Hash a two-file Prisma set, a rejected schema and an absent one.
 *  2. Hash a readable Swagger document, a rejected one and an absent one.
 *  3. Compare each with the framed SHA-256, or with no digest at all.
 *
 * @evidence contracts/testing.md#behavioral-verification prismaContentDigest and swaggerContentDigest return the exact digest of the authored bytes whether or not a parser would accept them, and the empty string for a file that does not exist.
 * @evidence contracts/testing.md#independent-expectations The expected Prisma framing, path, NUL, hexadecimal file hash and line feed in request order, is assembled here from the authored bytes. test_prisma_source_loader_preserves_original_source_sets and test_swagger_source_loader_preserves_original_mixed_batch assemble the same framing for the JavaScript side.
 * @evidence contracts/testing.md#distinguishing-cases A two-file set exposes a lost separator, path or order. Rejected bytes differ from absent ones, which have no identity to remember.
 * @evidence contracts/testing.md#execution-ownership The native hash functions read t.TempDir files in the Go test process. No parser, Node child or product host starts. The evidence boundary of test-e2e proves the join: its watcher answers unchanged inputs after both loaders were removed.
 */
func TestSourceByteDigestsPreserveOriginalBridgeBoundaries(t *testing.T) {
  type source struct{ name, content string }
  hash := func(content string) string {
    sum := sha256.Sum256([]byte(content))
    return hex.EncodeToString(sum[:])
  }
  framed := func(sources []source) string {
    text := ""
    for _, file := range sources {
      text += file.name + "\x00" + hash(file.content) + "\n"
    }
    return hash(text)
  }
  write := func(t *testing.T, sources []source) (string, []string) {
    t.Helper()
    root, names := t.TempDir(), []string{}
    for _, file := range sources {
      absolute := filepath.Join(root, filepath.FromSlash(file.name))
      if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
        t.Fatal(err)
      }
      if err := os.WriteFile(absolute, []byte(file.content), 0o644); err != nil {
        t.Fatal(err)
      }
      names = append(names, file.name)
    }
    return root, names
  }

  for name, sources := range map[string][]source{
    "readable set": {
      {"prisma/schema.prisma", prismaBridgeSchema},
      {"prisma/seller.prisma", "model Extra {\n  id String @id @db.Uuid\n}\n"},
    },
    "invalid default": {{"prisma/schema.prisma", "model Sale {\n  id String @id\n  price Int @default(\n    0\n  )\n}\n"}},
  } {
    root, names := write(t, sources)
    if got, want := prismaContentDigest(root, names, newPrismaCapture(evidenceInputReader{})), framed(sources); got != want {
      t.Errorf("Prisma %s: digest = %q, want %q", name, got, want)
    }
    if got := prismaContentDigest(root, append(names, "prisma/absent.prisma"), newPrismaCapture(evidenceInputReader{})); got != "" {
      t.Errorf("Prisma %s with an absent file has the digest %q", name, got)
    }
  }
  for name, content := range map[string]string{
    "readable document": `{"openapi":"3.1.0","info":{"title":"B","version":"1"},"paths":{"/members":{"post":{"responses":{"200":{"description":"OK"}}}}}}`,
    "rejected version":  `{"openapi":"4.0.0","info":{"title":"B","version":"1"},"paths":{}}`,
  } {
    root, _ := write(t, []source{{"swagger.json", content}})
    if got, want := swaggerContentDigest(root, "swagger.json"), hash(content); got != want {
      t.Errorf("Swagger %s: digest = %q, want %q", name, got, want)
    }
    if got := swaggerContentDigest(root, "absent.json"); got != "" {
      t.Errorf("an absent Swagger document has the digest %q", got)
    }
  }
}
