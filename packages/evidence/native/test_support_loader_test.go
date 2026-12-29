package evidence

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// newTypeScriptLoader makes a loader over inventories alone. It reads through
// the given reader, or through the system without one.
func newTypeScriptLoader(root string, program map[string]*artifactInventory, readers ...evidenceInputReader) *typeScriptLoader {
  return newTypeScriptLoaderWithSources(root, program, nil, givenReader(readers))
}

// loadTypeScriptInventories collects what the TypeScript globs of config select
// among sources.
func loadTypeScriptInventories(root string, sources []*shimast.SourceFile, config graphConfig, inputs evidenceInputReader) map[string]*artifactInventory {
  inventories := map[string]*artifactInventory{}
  extendTypeScriptInventoriesMatched(root, sources, config, inventories, nil, newTypeScriptSourcePaths(root, inputs), nil)
  return inventories
}

// scanTypeScriptInventory scans a file whose address is its path in the project.
func scanTypeScriptInventory(path string, file *shimast.SourceFile) *artifactInventory {
  return scanTypeScriptInventoryAt(artifactAddress{
    Base:     populationBase{Default: true},
    Relative: path,
    Display:  path,
    Key:      path,
  }, file)
}

// swaggerContentDigest is the digest of a local document, and empty for one that
// cannot be taken.
func swaggerContentDigest(root string, source string, readers ...evidenceInputReader) string {
  digest, _ := readSwaggerSource(root, source, givenReader(readers))
  return digest
}

func givenReader(readers []evidenceInputReader) evidenceInputReader {
  if len(readers) != 0 {
    return readers[0]
  }
  return evidenceInputReader{}
}
