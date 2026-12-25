// Package ttsc_test exposes unexported utility and driver symbols to the
// utility test suite via go:linkname. The blank imports on driver and utility
// ensure both packages are linked into the test binary so the linkname
// directives below resolve at link time.
package ttsc_test

import (
  "bytes"
  "io"
  "os"
  _ "unsafe"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
  _ "github.com/samchon/ttsc/packages/ttsc/utility"
)

// utilityCommand is one utility command that takes its linked plugins and
// streams as values, so tests that use it can run beside each other.
type utilityCommand func(args []string, linked []any, stdout, stderr io.Writer) int

//go:linkname utilityRunBuild github.com/samchon/ttsc/packages/ttsc/utility.runBuild
func utilityRunBuild(args []string, linked []any, stdout, stderr io.Writer) int

//go:linkname utilityRunCheck github.com/samchon/ttsc/packages/ttsc/utility.runCheck
func utilityRunCheck(args []string, linked []any, stdout, stderr io.Writer) int

//go:linkname utilityRunTransform github.com/samchon/ttsc/packages/ttsc/utility.runTransform
func utilityRunTransform(args []string, linked []any, stdout, stderr io.Writer) int

// runUtility runs command over args with the manifest's plugins linked in order
// and returns its status, standard output and standard error. It never passes a
// nil list, which would select the process registry and environment.
func runUtility(command utilityCommand, args []string, linked ...any) (int, string, string) {
  var stdout, stderr bytes.Buffer
  code := command(args, append([]any{}, linked...), &stdout, &stderr)
  return code, stdout.String(), stderr.String()
}

//go:linkname utilityFilterHostArgs github.com/samchon/ttsc/packages/ttsc/utility.filterHostArgs
func utilityFilterHostArgs(args []string) []string

//go:linkname utilityParsePluginEntries github.com/samchon/ttsc/packages/ttsc/utility.parsePluginEntries
func utilityParsePluginEntries(input string) ([]driver.PluginEntry, error)

//go:linkname utilitySetLinkedPluginManifest github.com/samchon/ttsc/packages/ttsc/utility.setLinkedPluginManifest
func utilitySetLinkedPluginManifest(input string) func()

//go:linkname utilityShouldRemoveComments github.com/samchon/ttsc/packages/ttsc/utility.shouldRemoveComments
func utilityShouldRemoveComments(prog *driver.Program) bool

//go:linkname utilityAPIOutputKey github.com/samchon/ttsc/packages/ttsc/utility.apiOutputKey
func utilityAPIOutputKey(cwd, fileName string) string

//go:linkname utilityServeChecks github.com/samchon/ttsc/packages/ttsc/utility.serveChecks
func utilityServeChecks(command string, in io.Reader, out, errOut io.Writer, args []string, linked []any, memory *residentmemory.Releaser) int

//go:linkname utilityServeSources github.com/samchon/ttsc/packages/ttsc/utility.serveSources
func utilityServeSources(in io.Reader, out, errOut io.Writer, args []string, linked []any, memory *residentmemory.Releaser) int

//go:linkname utilityServeTransforms github.com/samchon/ttsc/packages/ttsc/utility.runTransformServe
func utilityServeTransforms(in io.Reader, out, errOut io.Writer, args []string, write func(*driver.Program, []driver.Diagnostic, string, ...*driver.TransformGraph) int, linked []any, memory *residentmemory.Releaser) int

// runCheckServe is RunCheckServe with the manifest's plugins linked in order.
func runCheckServe(in io.Reader, out io.Writer, args []string, linked ...any) int {
  return utilityServeChecks("check-serve", in, out, os.Stderr, args, append([]any{}, linked...), residentmemory.New(nil, residentmemory.IdlePeriod))
}

// runServe is RunServe with the manifest's plugins linked in order.
func runServe(in io.Reader, out io.Writer, args []string, linked ...any) int {
  return utilityServeSources(in, out, os.Stderr, args, append([]any{}, linked...), residentmemory.New(nil, residentmemory.IdlePeriod))
}

// runTransformServe is RunTransformServe with the manifest's plugins linked in
// order.
func runTransformServe(in io.Reader, out, errOut io.Writer, linked ...any) int {
  return utilityServeTransforms(in, out, errOut, nil, nil, append([]any{}, linked...), residentmemory.New(nil, residentmemory.IdlePeriod))
}
