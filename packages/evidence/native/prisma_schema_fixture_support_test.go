package evidence

import (
  "os"
  "path/filepath"
  "sort"
  "testing"
)

const prismaBridgeSchema = `datasource db {
  provider = "postgresql"
}

/// A sale.
model Sale {
  id        String @id @db.Uuid
  price     Int
  seller_id String @db.Uuid
  seller    Seller @relation(fields: [seller_id], references: [id])
}

model Seller {
  id    String @id @db.Uuid
  sales Sale[]
}
`

func mustGlobSet(t *testing.T, patterns []string) globSet {
  t.Helper()
  globs, err := newGlobSet(patterns)
  if err != nil {
    t.Fatal(err)
  }
  return globs
}

// rememberDecodedPrismaSchema writes one schema set and stores the models it
// parses to, so a graph case reaches the loader's answer without a Node start.
//
// The files are named as the rule names them, relative to its root. The root
// holds no `node_modules`, so a set the rule composes differently misses the
// cache and fails on its loader instead of passing on other models. The cache is
// shared by the whole package and keeps the first answer of equal bytes, so an
// entry another case left for this set is dropped first.
func rememberDecodedPrismaSchema(t *testing.T, root string, files map[string]string, models ...prismaModel) {
  t.Helper()
  sources := []string{}
  for source, content := range files {
    sources = append(sources, source)
    absolute := filepath.Join(root, filepath.FromSlash(source))
    if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(absolute, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  sort.Strings(sources)
  digest := prismaContentDigest(root, sources)
  if digest == "" {
    t.Fatal("the schema set must have a readable cache identity")
  }
  prismaSchemas.mutex.Lock()
  delete(prismaSchemas.entries, digest)
  for index, existing := range prismaSchemas.order {
    if existing == digest {
      prismaSchemas.order = append(prismaSchemas.order[:index], prismaSchemas.order[index+1:]...)
      break
    }
  }
  prismaSchemas.mutex.Unlock()
  prismaSchemas.store(digest, prismaSetOutcome{Models: models, digest: digest})
}

// decodedPrismaBridgeModels is what prismaBridgeSchema parses to, as the
// located case of TestPrismaDecodedOutcomesPreserveLocationsAndRejection states
// it. test-evidence proves the parser's own answer for the same schema.
func decodedPrismaBridgeModels() []prismaModel {
  return []prismaModel{
    {Name: "Sale", Documentation: "A sale.", Fields: []prismaField{
      {Name: "id", Symbol: "column"}, {Name: "price", Symbol: "column"},
      {Name: "seller_id", Symbol: "column"}, {Name: "seller", Symbol: "relation"},
    }},
    {Name: "Seller", Fields: []prismaField{{Name: "id", Symbol: "column"}, {Name: "sales", Symbol: "relation"}}},
  }
}
