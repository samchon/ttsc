package driver_test

import (
  "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  _ "unsafe"
)

//go:linkname driverPluginRegistry github.com/samchon/ttsc/packages/ttsc/driver.pluginRegistry
var driverPluginRegistry []any

//go:linkname driverConvertDiagnostics github.com/samchon/ttsc/packages/ttsc/driver.convertDiagnostics
func driverConvertDiagnostics(in []*ast.Diagnostic) []driver.Diagnostic

//go:linkname driverIsUnusedOverloadSignatureTypeParameterDiagnostic github.com/samchon/ttsc/packages/ttsc/driver.isUnusedOverloadSignatureTypeParameterDiagnostic
func driverIsUnusedOverloadSignatureTypeParameterDiagnostic(d *ast.Diagnostic) bool

//go:linkname driverApplyRewrites github.com/samchon/ttsc/packages/ttsc/driver.applyRewrites
func driverApplyRewrites(outputName, text, srcPath string, rs *driver.RewriteSet, cursors map[string]int) (string, error)

func resetLinkedPluginRegistry() {
  driverPluginRegistry = nil
}

// linkedPlugins is a transform-stage manifest that carries its plugins, in
// order. A test that loads through it leaves the registry and the environment
// alone, so it runs beside others.
func linkedPlugins(plugins ...any) *[]driver.PluginEntry {
  entries := make([]driver.PluginEntry, 0, len(plugins))
  for _, plugin := range plugins {
    entries = append(entries, driver.PluginEntry{Name: "linked", Stage: "transform", Plugin: plugin})
  }
  return &entries
}
