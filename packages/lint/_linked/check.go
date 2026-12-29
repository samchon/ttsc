// Package linked registers lint with a host that already owns a compiler Program.
// The native build copies this adapter into its host module on request.
package linked

import (
  "os"

  "github.com/samchon/ttsc/packages/lint/linthost"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

func init() { driver.RegisterPlugin(check{}) }

type check struct{}

func (check) CheckDiagnostics(program *driver.Program, context driver.PluginContext) []driver.Diagnostic {
  return linthost.CheckLinkedProgram(program, context, os.Getenv("TTSC_LINKED_LINT_ARGS"))
}
