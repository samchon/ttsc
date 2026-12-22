package evidence

import "strings"

// readdressTypeScriptInventory returns the inventory a scan of the same source
// under another address would give.
//
// Only identities and locations name the address. What the file declares, says
// and exports does not depend on it, so a population of another root and the
// module loader, which ask for one file under two addresses, share one walk of
// its tree. The scan keeps the immutable parts, and every record that names the
// address is copied.
func readdressTypeScriptInventory(scanned *artifactInventory, address artifactAddress) *artifactInventory {
  from, to := scanned.Address, address.Key
  identity := func(id string) string {
    if rest, addressed := strings.CutPrefix(id, "typescript:"+from+":"); addressed {
      return "typescript:" + to + ":" + rest
    }
    return id
  }
  identities := func(ids []string) []string {
    moved := make([]string, len(ids))
    for index, id := range ids {
      moved[index] = identity(id)
    }
    return moved
  }
  inventory := *scanned
  inventory.Address, inventory.Path = to, address.Display
  inventory.Units = nil
  for _, unit := range scanned.Units {
    moved := *unit
    moved.ID, moved.ParentID, moved.Path = identity(unit.ID), identity(unit.ParentID), address.Display
    inventory.Units = append(inventory.Units, &moved)
  }
  inventory.Declarations = nil
  for _, declaration := range scanned.Declarations {
    moved := *declaration
    moved.ID, moved.Path = identity(declaration.ID), address.Display
    // A block of several declarations joins one position of each with a bar.
    moved.HostID = strings.ReplaceAll("|"+declaration.HostID, "|"+from+":", "|"+to+":")[1:]
    moved.SemanticHostIDs = identities(declaration.SemanticHostIDs)
    inventory.Declarations = append(inventory.Declarations, &moved)
  }
  inventory.Reviews = nil
  for _, review := range scanned.Reviews {
    moved := *review
    moved.Path, moved.SemanticHostIDs = address.Display, identities(review.SemanticHostIDs)
    inventory.Reviews = append(inventory.Reviews, &moved)
  }
  inventory.Unreadable = nil
  for _, problem := range scanned.Unreadable {
    inventory.Unreadable = append(inventory.Unreadable, relocateUnreadableTag(problem, scanned.Path, address.Display))
  }
  inventory.SemanticHash = computeInventorySemanticHash(&inventory)
  return &inventory
}
