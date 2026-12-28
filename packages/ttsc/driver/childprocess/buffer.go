package childprocess

import "bytes"

// Buffer keeps the first Limit bytes of a stream.
//
// @evidence contracts/common.md#principled-implementation Every write is measured against the room left, so the kept bytes are a prefix of the stream and never exceed the limit.
// @evidence contracts/common.md#clear-and-simple-design One field decides between the two answers to a longer stream: to cut it, or to end its copy with an error.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Exceeded tells a cut stream from a whole one of the same length, so a prefix is never taken for the answer.
// @evidence contracts/common.md#meaningful-documentation The fields state both policies and what a reader may conclude.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type holds bytes in memory and reaches no system.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy. Write answers for the copies.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing.
// @evidence contracts/performance.md#bound-retention-and-release-resources Limit bounds the kept bytes, and the owner of the buffer releases them.
type Buffer struct {
  // kept is no embedded field: its ReadFrom and WriteString, which io.Copy and
  // io.WriteString prefer, would let every byte past the limit.
  kept bytes.Buffer

  // Limit is the number of bytes to keep.
  Limit int

  // Refusal ends the copy of a stream that outgrows Limit, and with it the
  // program behind the stream. Without it the rest is read and dropped, so the
  // program can finish.
  Refusal error

  // Exceeded reports that the stream had more than Limit bytes.
  Exceeded bool
}

// Write keeps what fits of content.
//
// @evidence contracts/common.md#principled-implementation It keeps the bytes that fit in the order of the stream and marks the first one that does not.
// @evidence contracts/common.md#clear-and-simple-design Both policies share one rule for the kept bytes and differ in the returned error.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A cut is recorded in Exceeded and is not silent.
// @evidence contracts/common.md#meaningful-documentation The type states what happens to the rest of a stream.
// @evidence contracts/portability.md#os-neutral-implementation It handles bytes in memory without a call to the system.
// @evidence contracts/performance.md#efficient-algorithms Each kept byte is copied once, besides the growth of the buffer.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Every write holds new bytes.
// @evidence contracts/performance.md#bound-retention-and-release-resources The kept bytes never exceed Limit. The owner of the buffer releases them.
func (buffer *Buffer) Write(content []byte) (int, error) {
  if room := buffer.Limit - buffer.kept.Len(); len(content) > room {
    buffer.Exceeded = true
    buffer.kept.Write(content[:max(room, 0)])
    return len(content), buffer.Refusal
  }
  return buffer.kept.Write(content)
}

// Len returns the number of kept bytes.
//
// @evidence contracts/common.md#principled-implementation It reads the length of the kept prefix.
// @evidence contracts/common.md#clear-and-simple-design It exposes one number of the private buffer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The length says nothing about a cut, which Exceeded reports.
// @evidence contracts/common.md#meaningful-documentation The comment states what is counted.
// @evidence contracts/portability.md#os-neutral-implementation It handles memory only.
// @evidence contracts/performance.md#efficient-algorithms It takes constant time.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reading a length is no reusable work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is acquired.
func (buffer *Buffer) Len() int { return buffer.kept.Len() }

// Bytes returns the kept bytes, which stay valid until the next Write.
//
// @evidence contracts/common.md#principled-implementation It returns the kept prefix itself.
// @evidence contracts/common.md#clear-and-simple-design A decoder reads the bytes without a copy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The slice says nothing about a cut, which Exceeded reports.
// @evidence contracts/common.md#meaningful-documentation The comment states how long the slice is valid.
// @evidence contracts/portability.md#os-neutral-implementation It handles memory only.
// @evidence contracts/performance.md#efficient-algorithms It takes constant time and copies nothing.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reading a slice is no reusable work.
// @evidence contracts/performance.md#bound-retention-and-release-resources The slice keeps the storage of the buffer alive, at most twice Limit after growth.
func (buffer *Buffer) Bytes() []byte { return buffer.kept.Bytes() }

// String returns a copy of the kept bytes as text.
//
// @evidence contracts/common.md#principled-implementation It returns the kept prefix.
// @evidence contracts/common.md#clear-and-simple-design A message takes the text as it stands.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The text says nothing about a cut, which Exceeded reports.
// @evidence contracts/common.md#meaningful-documentation The comment states that the text is a copy.
// @evidence contracts/portability.md#os-neutral-implementation It handles memory only.
// @evidence contracts/performance.md#efficient-algorithms It copies the kept bytes once.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A caller that needs the text twice keeps it.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the text.
func (buffer *Buffer) String() string { return buffer.kept.String() }
