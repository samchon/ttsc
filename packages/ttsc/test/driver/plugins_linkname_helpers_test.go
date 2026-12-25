package driver_test

import (
  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  _ "unsafe"
)

//go:linkname driverLoadProgram github.com/samchon/ttsc/packages/ttsc/driver.loadProgram
func driverLoadProgram(cwd, tsconfigPath string, options driver.LoadProgramOptions, registry []any, beginBatch func() func()) (*driver.Program, []driver.Diagnostic, error)

//go:linkname driverConvertDiagnostics github.com/samchon/ttsc/packages/ttsc/driver.convertDiagnostics
func driverConvertDiagnostics(in []*ast.Diagnostic) []driver.Diagnostic

//go:linkname driverIsUnusedOverloadSignatureTypeParameterDiagnostic github.com/samchon/ttsc/packages/ttsc/driver.isUnusedOverloadSignatureTypeParameterDiagnostic
func driverIsUnusedOverloadSignatureTypeParameterDiagnostic(d *ast.Diagnostic) bool

//go:linkname driverApplyRewrites github.com/samchon/ttsc/packages/ttsc/driver.applyRewrites
func driverApplyRewrites(outputName, text, srcPath string, rs *driver.RewriteSet, cursors map[string]int) (string, error)

// loadRegistered is driver.LoadProgram in a process that registered exactly the
// given plugins, in order.
func loadRegistered(cwd, tsconfigPath string, options driver.LoadProgramOptions, plugins ...any) (*driver.Program, []driver.Diagnostic, error) {
  return driverLoadProgram(cwd, tsconfigPath, options, plugins, shimcompiler.BeginBatchOnceForProgram)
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
