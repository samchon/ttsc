package evidence

import (
  "sort"
  "testing"
)

// twoRootedPrismaGraph configures one claim whose two Prisma references reach a
// schema through two different roots.
func twoRootedPrismaGraph(t *testing.T, root string) graphConfig {
  t.Helper()
  return decodeInventoryConfig(t, root, `{"claims":[{
    "type":"typescript",
    "files":["src/**"],
    "reference":[
      {"type":"prisma","root":"store","files":["**/*.prisma"],"symbol":"model"},
      {"type":"prisma","root":"mirror","files":["**/*.prisma"],"symbol":"model"}
    ]
  }]}`)
}

// prismaPopulationPaths lists the spelling each loaded inventory answers by.
func prismaPopulationPaths(inventories map[string]*artifactInventory) []string {
  paths := []string{}
  for _, inventory := range inventories {
    paths = append(paths, inventory.Path)
  }
  sort.Strings(paths)
  return paths
}

// prismaInventoryAt returns the single inventory whose spelling is this one.
func prismaInventoryAt(
  t *testing.T,
  inventories map[string]*artifactInventory,
  path string,
) *artifactInventory {
  t.Helper()
  found := []*artifactInventory{}
  for _, inventory := range inventories {
    if inventory.Path == path {
      found = append(found, inventory)
    }
  }
  if len(found) != 1 {
    t.Fatalf("population '%s' must own exactly one inventory, got %d", path, len(found))
  }
  return found[0]
}
