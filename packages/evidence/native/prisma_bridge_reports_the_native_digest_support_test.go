package evidence

import (
  "os"
  "path/filepath"
  "testing"
)

// prismaBridgeRoot materializes a project the real Node bridge can load from.
//
// The temporary project lies outside the checkout. Its node_modules links this
// package and the Prisma parser it pins, as a consumer install would, so the
// bridge resolves @ttsc/evidence and the project's own parser from the root.
// Fixture preparation never installs a consumer or compiles the loader.
func prismaBridgeRoot(t *testing.T, files map[string]string) string {
  t.Helper()
  if _, err := os.Stat(filepath.Join("..", "lib", "internal", "loadPrismaModels.js")); err != nil {
    t.Fatalf("the bridge loader must be compiled before it can be exercised; run `pnpm build`: %v", err)
  }
  evidence, err := filepath.Abs("..")
  if err != nil {
    t.Fatal(err)
  }
  parser, err := filepath.EvalSymlinks(filepath.Join(evidence, "node_modules", "@prisma", "prisma-schema-wasm"))
  if err != nil {
    t.Fatal(err)
  }
  // The root is absolute, as every production caller passes it.
  root := t.TempDir()
  for link, target := range map[string]string{
    filepath.Join(root, "node_modules", "@ttsc", "evidence"):              evidence,
    filepath.Join(root, "node_modules", "@prisma", "prisma-schema-wasm"): parser,
  } {
    if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := linkDirectory(t, target, link); err != nil {
      t.Fatal(err)
    }
  }
  for relative, content := range files {
    absolute := filepath.Join(root, filepath.FromSlash(relative))
    if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(absolute, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  return root
}

func mustGlobSet(t *testing.T, patterns []string) globSet {
  t.Helper()
  globs, err := newGlobSet(patterns)
  if err != nil {
    t.Fatal(err)
  }
  return globs
}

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
