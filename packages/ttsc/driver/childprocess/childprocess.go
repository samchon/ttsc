// Package childprocess starts the programs that a native host asks for an
// answer: Node.js, Git, the Go toolchain, the compiler and native plugins.
package childprocess

import (
  "errors"
  "io"
  "os"
  "os/exec"
  "time"
)

// outputDelay is how long a program's streams stay open after it ended or was
// cancelled. What the program wrote itself is read within it.
const outputDelay = time.Second

// LimitWait bounds the wait for command's streams, unless its caller has set a
// bound. A descendant that inherited them, such as a daemon a config file
// starts, would otherwise keep the wait open for as long as it lives.
//
// The bound closes the pipes to the program. It does not end a read of
// command.Stdin, so an input that stays open without a byte, such as an
// editor's, is written to Cmd.StdinPipe by its owner instead.
//
// @evidence contracts/common.md#principled-implementation Command.WaitDelay is the documented bound of os/exec for streams that a descendant holds open.
// @evidence contracts/common.md#clear-and-simple-design A caller that starts a resident program itself needs the bound alone; Run and Output add it to their own start.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The bound begins when the program ends or is cancelled. It is no deadline for the work of the program.
// @evidence contracts/common.md#meaningful-documentation The comment names who can hold a stream open and when a caller's own bound stands.
// @evidence contracts/portability.md#os-neutral-implementation os/exec closes the pipes of the parent on every system. The descendant itself is neither found nor ended.
// @evidence contracts/performance.md#efficient-algorithms It sets one field.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Setting a field is no reusable work.
// @evidence contracts/performance.md#bound-retention-and-release-resources With the bound, Wait closes the pipes a second after the program at the latest, which ends every copy that waits for a pipe.
func LimitWait(command *exec.Cmd) {
  if command.WaitDelay == 0 {
    command.WaitDelay = outputDelay
  }
}

// Run runs command as exec.Cmd.Run does and ends with the program, even while a
// descendant still holds its streams.
//
// @evidence contracts/common.md#principled-implementation The status of the program decides the result. A stream that a descendant keeps is no failure of the program.
// @evidence contracts/common.md#clear-and-simple-design One owner of the bound and of its error replaces a copy at every start.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only ErrWaitDelay, which os/exec reports for a program that ended with status 0, becomes a success, and only if no Buffer refused a stream. Every other error is returned as it is.
// @evidence contracts/common.md#meaningful-documentation The comment states the one difference from exec.Cmd.Run.
// @evidence contracts/portability.md#os-neutral-implementation The start, the wait and the bound are those of os/exec on every system.
// @evidence contracts/performance.md#efficient-algorithms It starts one program and copies its streams once.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller decides when an answer can be kept.
// @evidence contracts/performance.md#bound-retention-and-release-resources The program is reaped and its pipes are closed before Run returns.
func Run(command *exec.Cmd) error {
  LimitWait(command)
  return ended(command, command.Run())
}

// Output is Run for a program whose standard output is the answer. As with
// exec.Cmd.Output, an exec.ExitError holds the start and the end of a standard
// error stream that the caller did not take.
//
// @evidence contracts/common.md#principled-implementation The status of the program decides the result, as in Run. A reader that needs a whole answer decodes it.
// @evidence contracts/common.md#clear-and-simple-design It differs from Run in the collected stream only.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The bytes read so far are returned beside an error and never replaced by an empty answer.
// @evidence contracts/common.md#meaningful-documentation The comment states where the output and the error text are found.
// @evidence contracts/portability.md#os-neutral-implementation The start, the wait and the bound are those of os/exec on every system.
// @evidence contracts/performance.md#efficient-algorithms It starts one program and keeps its output once.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller decides when an answer can be kept.
// @evidence contracts/performance.md#bound-retention-and-release-resources The program is reaped and its pipes are closed before Output returns. The caller owns the bytes, whose number the program decides.
func Output(command *exec.Cmd) ([]byte, error) {
  LimitWait(command)
  output, err := command.Output()
  return output, ended(command, err)
}

// ended turns the error of os/exec for a program that ended well, but whose
// streams a descendant held until the bound, into a success.
//
// os/exec reports that error instead of one from the copy of a stream, so the
// refusal of a Buffer is read from the buffer. No copy runs any more here.
func ended(command *exec.Cmd, err error) error {
  if !errors.Is(err, exec.ErrWaitDelay) {
    return err
  }
  for _, stream := range []io.Writer{command.Stdout, command.Stderr} {
    if buffer, limited := stream.(*Buffer); limited && buffer.Exceeded && buffer.Refusal != nil {
      return buffer.Refusal
    }
  }
  return nil
}

// NodeName is the command that the search path resolves to Node.js.
const NodeName = "node"

// NodeBinary names the Node.js that runs scripts for a native host: the one the
// launcher runs in, or the first on the search path without a launcher.
//
// @evidence contracts/common.md#principled-implementation The launcher states its own runtime in TTSC_NODE_BINARY, so a script runs in the Node.js that the user started.
// @evidence contracts/common.md#clear-and-simple-design One reader of the variable replaces a copy at every start.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A named runtime that does not exist fails at its start and is not replaced by another.
// @evidence contracts/common.md#meaningful-documentation The comment states whose runtime is meant and the case without a launcher.
// @evidence contracts/portability.md#os-neutral-implementation os/exec resolves the bare name by the rules of the system.
// @evidence contracts/performance.md#efficient-algorithms It reads one variable.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The variable is read for each start, which costs far more.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func NodeBinary() string {
  if node := os.Getenv("TTSC_NODE_BINARY"); node != "" {
    return node
  }
  return NodeName
}
