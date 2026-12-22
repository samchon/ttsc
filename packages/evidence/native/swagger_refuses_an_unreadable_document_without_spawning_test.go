package evidence

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

/**
 * Verifies a local document without usable bytes is refused in this process.
 *
 * Such a document has no digest, so its rejection cannot be remembered. It used
 * to reach the normalizer instead, and a resident host started one process per
 * check for as long as a generated document was missing.
 *
 *  1. Remember a document's operations, then replace the file with nothing, a
 *     directory, bytes over the limit and bytes that are not UTF-8.
 *  2. Load each with `TTSC_NODE_BINARY` naming no executable.
 *  3. Assert the source is refused and the remembered operations stay unused.
 *  4. Restore the document and assert its operations are answered again.
 *
 * @evidence contracts/testing.md#behavioral-verification loadSwaggerInventories reports exactly one refusal naming swagger.json for every unusable state, never a normalizer that could not run, and returns a failed inventory without units.
 * @evidence contracts/testing.md#independent-expectations The absent executable turns any attempted process into another message. The 16 MiB limit and the UTF-8 requirement are the normalizer's documented admission rules, written here as literals.
 * @evidence contracts/testing.md#distinguishing-cases Absence, a directory, one byte over the limit and an invalid byte are separate refusals over a warmed cache, and the restored document separates a refusal from a source that stopped answering.
 * @evidence contracts/testing.md#execution-ownership TestSwaggerRefusesAnUnreadableDocumentWithoutSpawning calls the native loader directly in the shared Go unit process over authored files and cache state. No Node child, installed decoder, compiler host or native build is created.
 */
func TestSwaggerRefusesAnUnreadableDocumentWithoutSpawning(t *testing.T) {
  isolateSwaggerCache(t)
  root := writeInventoryFixture(t, "swagger.json", swaggerCacheDocument)
  warmSwaggerCache(t, root, "swagger.json")
  t.Setenv("TTSC_NODE_BINARY", filepath.Join(t.TempDir(), "node-that-does-not-exist"))
  document := filepath.Join(root, "swagger.json")
  load := func() (*artifactInventory, []string) {
    inventories, problems := loadSwaggerInventories(root, swaggerCacheConfig(t, "swagger.json"))
    return inventories["swagger.json"], problemMessages(problems)
  }

  for _, c := range []struct {
    name    string
    replace func() error
    reason  string
  }{
    {"absent", func() error { return nil }, "swagger.json"},
    {"directory", func() error { return os.Mkdir(document, 0o755) }, "swagger.json"},
    {"over the limit", func() error {
      if err := os.WriteFile(document, nil, 0o644); err != nil {
        return err
      }
      return os.Truncate(document, 16*1024*1024+1)
    }, "exceeds the 16777216 byte limit"},
    {"not UTF-8", func() error { return os.WriteFile(document, []byte("{\"openapi\":\"\xff\"}"), 0o644) }, "not valid UTF-8"},
  } {
    if err := os.Remove(document); err != nil && !os.IsNotExist(err) {
      t.Fatal(err)
    }
    if err := c.replace(); err != nil {
      t.Fatal(err)
    }
    inventory, messages := load()
    if len(messages) != 1 ||
      !strings.Contains(messages[0], "could not normalize Swagger source 'swagger.json'") ||
      !strings.Contains(messages[0], c.reason) {
      t.Fatalf("%s: want one refusal of the source, got %v", c.name, messages)
    }
    if !inventory.LoadFailed || len(inventory.Units) != 0 {
      t.Fatalf("%s: a refused document kept units %v", c.name, swaggerTargets(inventory))
    }
  }

  if err := os.WriteFile(document, []byte(swaggerCacheDocument), 0o644); err != nil {
    t.Fatal(err)
  }
  if inventory, messages := load(); len(messages) != 0 || len(inventory.Units) != 1 {
    t.Fatalf("the restored document must answer from memory, got %v and %v", swaggerTargets(inventory), messages)
  }
}
