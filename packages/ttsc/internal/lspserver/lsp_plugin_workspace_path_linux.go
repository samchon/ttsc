package lspserver

import "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"

// Keep the original bytes and resolve links before any following "..".
func workspacePhysicalDirectory(location string) (string, error) {
  return pathidentity.Physical(location)
}
