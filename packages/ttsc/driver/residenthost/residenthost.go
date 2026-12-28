// Package residenthost reads the requests of a host that answers more than one
// before it exits.
package residenthost

import (
  "bufio"
  "fmt"
  "io"
  "strings"
)

// Memory is what a host does with the garbage of its answers.
// *residentmemory.Releaser is one.
//
// @evidence contracts/common.md#principled-implementation The two calls stand for the two events that decide a release: a request arrives, and its answer is written.
// @evidence contracts/common.md#clear-and-simple-design A host that also collects after an answer replaces one method and keeps the loop.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Neither call is optional, so no host can forget one.
// @evidence contracts/common.md#meaningful-documentation The comment names the implementation that every host uses.
// @evidenceExclude contracts/portability.md#os-neutral-implementation An interface asks nothing of the system.
// @evidenceExclude contracts/performance.md#efficient-algorithms An interface chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work An interface computes nothing.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources An interface holds nothing.
type Memory interface {
  // BeforeRequest cancels a release that waits for the host to idle.
  //
  // @evidence contracts/common.md#principled-implementation A request ends the idleness, and so does the end of the input.
  // @evidence contracts/common.md#clear-and-simple-design One call without arguments.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts A release that runs already is not claimed to be cancelled.
  // @evidence contracts/common.md#meaningful-documentation The comment states what is cancelled.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The method is a signature without a body.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method is a signature without a body.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work The method is a signature without a body.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The method is a signature without a body.
  BeforeRequest()
  // AfterAnswer schedules a release for when the host idles.
  //
  // @evidence contracts/common.md#principled-implementation The garbage of an answer is unreachable once the answer is written.
  // @evidence contracts/common.md#clear-and-simple-design One call without arguments.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The schedule belongs to the implementation, and the loop does not wait for it.
  // @evidence contracts/common.md#meaningful-documentation The comment states when the release is due.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The method is a signature without a body.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method is a signature without a body.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work The method is a signature without a body.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The method is a signature without a body.
  AfterAnswer()
}

// Serve hands each request line of in to answer, which writes its answer, until
// in ends. It then returns nil.
//
// A line has no length limit: a request can carry the text of a whole file, and
// a cap would end the host at an arbitrary size. A line of spaces asks nothing
// and leaves memory alone. A last line without a break is a request.
//
// An error of answer ends the loop at once and is returned as it is. An error of
// in is returned as `<lost>: <cause>`, after the requests read before it were
// answered.
//
// Memory hears of each request before answer runs and again after it succeeded.
// The end of the loop cancels a release that waits. It joins none that runs,
// since the exit of the process returns all memory.
//
// @evidence contracts/common.md#principled-implementation One line is one request for every host, and a release follows only a written answer.
// @evidence contracts/common.md#clear-and-simple-design The loop owns the lines, the order of the calls and the end. The host owns the request, the answer, the message and the status.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed answer is not tried again, and a lost stream is never reported as a clean end.
// @evidence contracts/common.md#meaningful-documentation The comment states what a request is, both errors and the calls to memory.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Lines come from a supplied stream. A carriage return before the break is a space.
// @evidence contracts/performance.md#efficient-algorithms Each byte is read once and copied into one line.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work What two requests share belongs to the host.
// @evidence contracts/performance.md#bound-retention-and-release-resources One line is held at a time. The caller owns the stream.
func Serve(in io.Reader, lost string, memory Memory, answer func(line string) error) error {
  defer memory.BeforeRequest()
  reader := bufio.NewReader(in)
  for {
    raw, readErr := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      memory.BeforeRequest()
      if err := answer(line); err != nil {
        return err
      }
      memory.AfterAnswer()
    }
    if readErr == io.EOF {
      return nil
    }
    if readErr != nil {
      return fmt.Errorf("%s: %w", lost, readErr)
    }
  }
}
