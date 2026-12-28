package main

import (
  "crypto/sha256"
  "errors"
  "fmt"
  "path/filepath"
  "sync/atomic"
  "testing"
)

// TestDiskWitnessTrustsOnlyStampsOlderThanItsClock verifies a recorded hash
// stands for a file only while every field of its metadata is unmoved and both
// stamps precede the clock reference of its device.
//
// A second write within one tick of the filesystem's clock leaves every field
// equal. A witness that accepted a stamp of the reference's own tick would
// answer with the bytes before that write for as long as the file stays, and
// no real write in a test hits that tick reliably.
//
//  1. Read a file under stamps before, at and after the reference, on a device
//     without one and as an object that is no file.
//  2. Move each field of a trusted file alone, and turn the clock back.
//  3. Move the file while it is read, and fail the read.
//  4. Mint a reference from a probe whose two stamps differ, and none in a folder
//     that does not exist.
//  5. Compare 64 files with their recorded hashes, all right and all wrong.
//
// @evidence contracts/testing.md#behavioral-verification The witness's own content, proven and mint operations decide over supplied metadata and bytes; the recorded hash or its absence is read back.
// @evidence contracts/testing.md#independent-expectations The reference and every stamp are literals, and the rule that only a strictly older stamp excludes a later equal write follows from the clock's resolution.
// @evidence contracts/testing.md#distinguishing-cases Each row differs from the one trusted file in a single field, so a comparison that omits the field or accepts the reference's own tick fails its row alone. The 64 right hashes contrast with 64 wrong ones.
// @evidence contracts/testing.md#execution-ownership Nothing is timed and no project file is read. The probe of the last step is created in the test's temporary directory and removed by the witness.
func TestDiskWitnessTrustsOnlyStampsOlderThanItsClock(t *testing.T) {
  const path = "/project/src/a.ts"
  const reference = 100
  trusted := diskMetadata{status: diskFile, device: 1, inode: 7, links: 1, mode: 0o644, size: 3, modified: 99, changed: 99}
  with := func(change func(*diskMetadata)) diskMetadata {
    metadata := trusted
    change(&metadata)
    return metadata
  }
  // read gives a witness that has read the file, which is found as after once
  // the bytes were taken.
  read := func(before, after diskMetadata, failure error) *diskWitness {
    witness := newDiskWitness("/project")
    witness.references = map[uint64]int64{1: reference, 3: reference}
    witness.metadata = func(string) diskMetadata { return after }
    witness.read = func(string) ([]byte, error) { return []byte("old"), failure }
    if content, _, err := witness.content(path, before); !errors.Is(err, failure) || failure == nil && string(content) != "old" {
      t.Fatalf("content = %q, %v", content, err)
    }
    return witness
  }

  for name, metadata := range map[string]diskMetadata{
    "written in the reference's tick": with(func(m *diskMetadata) { m.modified = reference }),
    "changed in the reference's tick": with(func(m *diskMetadata) { m.changed = reference }),
    "written after the reference":     with(func(m *diskMetadata) { m.modified = reference + 1 }),
    "on a device without a reference": with(func(m *diskMetadata) { m.device = 2 }),
    "a pipe":                          with(func(m *diskMetadata) { m.status = diskOther }),
    "unreadable metadata":             with(func(m *diskMetadata) { m.status = diskUnknown }),
  } {
    witness := read(metadata, metadata, nil)
    if _, proven := witness.proven(path, metadata); proven || len(witness.rows) != 0 {
      t.Errorf("a file %s was trusted", name)
    }
  }

  witness := read(trusted, trusted, nil)
  if hash, proven := witness.proven(path, trusted); !proven || hash != sha256.Sum256([]byte("old")) {
    t.Fatal("an unmoved file was not trusted")
  }
  for name, metadata := range map[string]diskMetadata{
    "status":            with(func(m *diskMetadata) { m.status = diskDirectory }),
    "device":            with(func(m *diskMetadata) { m.device = 3 }),
    "identity":          with(func(m *diskMetadata) { m.inode = 8 }),
    "link count":        with(func(m *diskMetadata) { m.links = 2 }),
    "mode":              with(func(m *diskMetadata) { m.mode = 0o600 }),
    "size":              with(func(m *diskMetadata) { m.size = 4 }),
    "modification time": with(func(m *diskMetadata) { m.modified = 98 }),
    "change time":       with(func(m *diskMetadata) { m.changed = 98 }),
  } {
    if _, proven := witness.proven(path, metadata); proven {
      t.Errorf("a file whose %s moved was trusted", name)
    }
  }
  if _, proven := witness.proven("/project/src/b.ts", trusted); proven {
    t.Error("a file never read was trusted")
  }
  witness.references[1] = trusted.modified
  if _, proven := witness.proven(path, trusted); proven {
    t.Error("a clock turned back kept its trust")
  }

  // What was known of a file that moves during a read, or cannot be read, goes.
  witness = read(trusted, trusted, nil)
  witness.metadata = func(string) diskMetadata { return with(func(m *diskMetadata) { m.size = 4 }) }
  if _, _, err := witness.content(path, trusted); err != nil || len(witness.rows) != 0 {
    t.Errorf("a file written during its read was trusted (%v)", err)
  }
  if witness := read(trusted, trusted, errors.New("denied")); len(witness.rows) != 0 {
    t.Error("an unreadable file was trusted")
  }
  unbegun := newDiskWitness("/project")
  unbegun.rows[path] = diskRow{metadata: trusted, hash: sha256.Sum256([]byte("old"))}
  if _, proven := unbegun.proven(path, trusted); proven {
    t.Error("a witness that never began trusted a file")
  }

  // The earlier stamp of the probe is the one every later write is past.
  for _, probe := range []struct {
    metadata diskMetadata
    want     map[uint64]int64
  }{
    {with(func(m *diskMetadata) { m.modified, m.changed = 50, 40 }), map[uint64]int64{1: 40}},
    {with(func(m *diskMetadata) { m.modified, m.changed = 40, 50 }), map[uint64]int64{1: 40}},
    {with(func(m *diskMetadata) { m.status = diskMissing }), map[uint64]int64{}},
  } {
    witness := newDiskWitness("/project")
    witness.references = map[uint64]int64{}
    witness.metadata = func(string) diskMetadata { return probe.metadata }
    witness.mint(t.TempDir())
    if len(witness.references) != len(probe.want) || witness.references[1] != probe.want[1] {
      t.Errorf("a probe of %+v gave %v", probe.metadata, witness.references)
    }
  }
  witness = newDiskWitness("/project")
  witness.references = map[uint64]int64{}
  if witness.mint(filepath.Join(t.TempDir(), "absent")); len(witness.references) != 0 {
    t.Errorf("a folder without a probe gave %v", witness.references)
  }

  // The first moved file answers for all. Every worker has a second one here,
  // and stops before it.
  recorded := map[string][sha256.Size]byte{}
  for index := range 64 {
    recorded[fmt.Sprintf("/project/%d.ts", index)] = sha256.Sum256([]byte("old"))
  }
  for _, content := range []string{"old", "new"} {
    var reads atomic.Int32
    witness := newDiskWitness("/project")
    witness.metadata = func(string) diskMetadata { return trusted }
    witness.read = func(string) ([]byte, error) {
      reads.Add(1)
      return []byte(content), nil
    }
    if holds := witness.holds(recorded); holds != (content == "old") {
      t.Errorf("files that hold %q are the recorded ones: %v", content, holds)
    }
    if count := int(reads.Load()); content == "old" && count != len(recorded) || content == "new" && count > 16 {
      t.Errorf("files that hold %q took %d reads", content, count)
    }
  }
}
