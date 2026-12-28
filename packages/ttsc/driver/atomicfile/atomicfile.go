// Package atomicfile puts a whole file in its place in one step, or leaves the
// place as it was.
//
// The bytes go to a staging file beside the place, which then takes the name. A
// reader never sees a part of them. After a failure the staging file is removed.
// Only a process that is killed meanwhile leaves one behind.
package atomicfile

import (
  "errors"
  "io/fs"
  "os"
  "path/filepath"
)

// StagingPrefix begins the name of each staging file that Write, WriteMode and
// Stream make. A folder that keeps its files for long removes old ones by it.
const StagingPrefix = ".ttsc-staging-"

// Write puts data at path, readable and writable by the owner alone.
//
// @evidence contracts/common.md#principled-implementation The place changes by one rename after the bytes were written and the file was closed without an error.
// @evidence contracts/common.md#clear-and-simple-design Callers that hold the bytes need no function of their own. Stream decides everything else.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Each failed step is returned, and none is repeated in another way.
// @evidence contracts/common.md#meaningful-documentation The comment states who may read the file.
// @evidence contracts/portability.md#os-neutral-implementation A rename in one folder replaces a file on every system. Windows takes the access from the folder.
// @evidence contracts/performance.md#efficient-algorithms The bytes are written once from the caller's slice.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call publishes the bytes that it was given.
// @evidence contracts/performance.md#bound-retention-and-release-resources Stream closes the file and removes it after a failure.
func Write(path string, data []byte) error {
  return Stream(path, whole(data))
}

// WriteMode is Write for a file with the permission bits of mode, whatever the
// mask of the process is.
//
// @evidence contracts/common.md#principled-implementation The bits are set on the open staging file, so the place never shows the file with others.
// @evidence contracts/common.md#clear-and-simple-design One step before the bytes tells it from Write.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A refused mode is an error and publishes nothing.
// @evidence contracts/common.md#meaningful-documentation The sentence states that the mask of the process does not count.
// @evidence contracts/portability.md#os-neutral-implementation Go sets the bits that the system knows. On Windows that is the write bit of the owner.
// @evidence contracts/performance.md#efficient-algorithms One call more than Write.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call publishes the bytes that it was given.
// @evidence contracts/performance.md#bound-retention-and-release-resources Stream closes the file and removes it after a failure.
func WriteMode(path string, data []byte, mode fs.FileMode) error {
  return Stream(path, func(file *os.File) error {
    if err := file.Chmod(mode); err != nil {
      return err
    }
    return whole(data)(file)
  })
}

// Stream puts what write writes at path. Any number of processes may do so at
// once: each has a staging file of its own, and the last rename stays.
//
// write must not close the file. It may sync it where the bytes have to outlive
// a loss of power, which Stream does not promise.
//
// @evidence contracts/common.md#principled-implementation The system chooses a free name for each staging file, so no writer touches the bytes of another.
// @evidence contracts/common.md#clear-and-simple-design The caller writes to a file and decides neither its name nor its end.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The place is never opened for writing and never removed first.
// @evidence contracts/common.md#meaningful-documentation The comment states the answer for several writers, the duty of write and what is not promised.
// @evidence contracts/portability.md#os-neutral-implementation The staging file lies in the folder of path, because a rename does not cross volumes.
// @evidence contracts/performance.md#efficient-algorithms The bytes reach the file without a copy of the whole.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call publishes what its caller writes.
// @evidence contracts/performance.md#bound-retention-and-release-resources The file is closed in every case and removed after a failure.
func Stream(path string, write func(*os.File) error) error {
  file, err := os.CreateTemp(filepath.Dir(path), StagingPrefix+"*")
  if err != nil {
    return err
  }
  return publish(native{}, file, file.Name(), path, write)
}

// Replace is Stream for a place that one process writes at a time and whose
// caller names the staging file. It writes over a file that a killed process
// left there, so at most one is ever left.
//
// @evidence contracts/common.md#principled-implementation One name suffices where writers follow each other, and opening it empties what an ended one left.
// @evidence contracts/common.md#clear-and-simple-design The caller that knows its writers takes this operation, and all others take Stream.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A staging file that cannot be opened is an error. It is neither removed nor replaced by another name.
// @evidence contracts/common.md#meaningful-documentation The comment states the condition for its use and what a killed process leaves.
// @evidence contracts/portability.md#os-neutral-implementation It uses the same steps as Stream on every system.
// @evidence contracts/performance.md#efficient-algorithms The bytes reach the file without a copy of the whole.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call publishes what its caller writes.
// @evidence contracts/performance.md#bound-retention-and-release-resources The file is closed in every case and removed after a failure.
func Replace(staging, path string, write func(*os.File) error) error {
  file, err := os.OpenFile(staging, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
  if err != nil {
    return err
  }
  return publish(native{}, file, staging, path, write)
}

// ReplaceIn is Replace below root, for a folder in which others can place links.
// The caller gives each writer a name of its own, and an existing file is an
// error.
//
// @evidence contracts/common.md#principled-implementation Every step goes through the open folder, so no link leads it elsewhere.
// @evidence contracts/common.md#clear-and-simple-design A root offers the same two steps as the system, and publish asks either.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An existing file is not written over, because another process or a link can own it.
// @evidence contracts/common.md#meaningful-documentation The comment states the use, the duty of the caller and the difference from Replace.
// @evidence contracts/portability.md#os-neutral-implementation os.Root keeps a path inside its folder on every system.
// @evidence contracts/performance.md#efficient-algorithms The bytes reach the file without a copy of the whole.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call publishes what its caller writes.
// @evidence contracts/performance.md#bound-retention-and-release-resources The file is closed in every case and removed after a failure. The caller keeps root.
func ReplaceIn(root *os.Root, staging, path string, write func(*os.File) error) error {
  file, err := root.OpenFile(staging, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
  if err != nil {
    return err
  }
  return publish(root, file, staging, path, write)
}

// folder is where the staging file takes its place. os.Root is one.
type folder interface {
  Rename(from, to string) error
  Remove(name string) error
}

type native struct{}

func (native) Rename(from, to string) error { return os.Rename(from, to) }
func (native) Remove(name string) error     { return os.Remove(name) }

func publish(in folder, file *os.File, staging, path string, write func(*os.File) error) error {
  err := errors.Join(write(file), file.Close())
  if err == nil {
    err = in.Rename(staging, path)
  }
  if err != nil {
    return errors.Join(err, in.Remove(staging))
  }
  return nil
}

func whole(data []byte) func(*os.File) error {
  return func(file *os.File) error {
    _, err := file.Write(data)
    return err
  }
}
