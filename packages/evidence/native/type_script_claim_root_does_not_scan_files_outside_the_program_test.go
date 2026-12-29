package evidence

import (
  "testing"
)

/**
 * Verifies a TypeScript claim root never discovers a sibling file that ttsc did
 * not supply.
 *
 * Reading a configured directory would silently widen the compiler Program and
 * make imported files, node_modules, and filesystem contents part of Evidence
 * by accident. The tsconfig root list must remain the only admission boundary.
 *
 *  1. Write a matching DTO under the configured sibling root.
 *  2. Supply no API source in `ctx.Sources`.
 *  3. Assert the on-disk file contributes no inventory.
 *  4. Supply the same file in the Program and assert its inventory.
 *
 * @evidence contracts/testing.md#behavioral-verification loadTypeScriptInventories must return nothing for a matching file that the Program does not hold, and one inventory when the Program holds it.
 * @evidence contracts/testing.md#independent-expectations The root list of the tsconfig is the only admission boundary, so a file on disk alone selects nothing.
 * @evidence contracts/testing.md#distinguishing-cases Both calls read the same file and configuration. Only the list of Program sources differs.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptClaimRootDoesNotScanFilesOutsideTheProgram runs as a Go unit entry in the native package. loadTypeScriptInventories executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestTypeScriptClaimRootDoesNotScanFilesOutsideTheProgram(t *testing.T) {
  project, config := rootedTypeScriptProgram(
    t,
    map[string]string{
      "packages/api/src/structures/ISale.ts": "export interface ISale {}",
    },
    `{"claims":[{
      "type":"typescript",
      "root":"../api",
      "files":["src/structures/**/*.ts"],
      "reference":{"type":"markdown","files":["docs/**/*.md"]}
    }]}`,
  )
  if inventories := loadTypeScriptInventories(project.root, nil, config, project.inputReader()); len(inventories) != 0 {
    t.Fatalf("an on-disk source outside ctx.Sources was materialized: %v", inventories)
  }
  if inventories := loadTypeScriptInventories(project.root, project.sources, config, project.inputReader()); len(inventories) != 1 {
    t.Fatalf("the same source in the Program must be materialized: %v", inventories)
  }
}
