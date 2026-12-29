package linthost

import (
  "io"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtsoptions "github.com/microsoft/typescript-go/shim/tsoptions"
)

// lintProcess is what the commands of one process take from that process, and
// where they report their work. The exported commands use theProcess. A nil
// process changes and reports nothing.
type lintProcess struct {
  // beginBatch opens the compiler's batch hook for the first batch load and
  // returns nil when the process has none.
  beginBatch func() func()
  // wrapHost sees the host of every Program below its parse cache. Nil leaves
  // the host as it is.
  wrapHost func(shimcompiler.CompilerHost) shimcompiler.CompilerHost
  // startMapper opens the connection to each content mapper of a Program, as
  // ProjectHosts.StartMappersWith describes. Nil starts the mapper's process.
  startMapper func(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error)
  // formatWork receives the work of the last format command that ran without a
  // type graph, cascadeWork one entry per refresh of a CLI fix or format, and
  // commandWork the copies and parses of the LSP commands. Each may be nil.
  formatWork  *formatWork
  cascadeWork *[]cascadePass
  commandWork *lspCommandWork
}

// theProcess is this process. It reports no work.
var theProcess = &lintProcess{beginBatch: shimcompiler.BeginBatchOnceForProgram}

// beginBatchOnce returns what runs once the Program of a batch load is bound.
func (p *lintProcess) beginBatchOnce() func() {
  if p == nil || p.beginBatch == nil {
    return nil
  }
  return p.beginBatch()
}

// wrapCompilerHost returns the host that the Programs of the process read.
func (p *lintProcess) wrapCompilerHost(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
  if p == nil || p.wrapHost == nil {
    return host
  }
  return p.wrapHost(host)
}

// openProjectHosts returns the hosts of the Programs built from parsed, whose
// content mappers the process starts.
func (p *lintProcess) openProjectHosts(parsed *shimtsoptions.ParsedCommandLine) *shimcompiler.ProjectHosts {
  hosts := shimcompiler.NewProjectHosts(parsed)
  if p != nil && p.startMapper != nil {
    hosts.StartMappersWith(p.startMapper)
  }
  return hosts
}

func (p *lintProcess) reportFormat(work formatWork) {
  if p != nil && p.formatWork != nil {
    *p.formatWork = work
  }
}

// observesCascades reports whether counting the parses of a refresh has a
// reader.
func (p *lintProcess) observesCascades() bool {
  return p != nil && p.cascadeWork != nil
}

// commands returns the report of the LSP commands, which is nil without a
// reader.
func (p *lintProcess) commands() *lspCommandWork {
  if p == nil {
    return nil
  }
  return p.commandWork
}
