package linthost

import (
  "bytes"
  "encoding/binary"
  "errors"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "slices"
  "unicode/utf16"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// writeEditedSource replaces the source at path, whose decoded text was before,
// with after. Edits are computed on text the compiler decoded, so the file's
// own encoding and byte order mark are read again here and kept.
//
// It reports false and writes nothing when the file no longer holds before:
// someone saved it after the compiler read it, and after would undo that save.
// The caller reads the file again. The comparison and the write are two
// operations, so a save between them can still be lost.
//
// UTF-16 with an unpaired surrogate or an odd last byte does not survive
// decoding. Such a file is an error, because no text can restore its bytes.
func writeEditedSource(path, before, after string) (bool, error) {
  raw, err := os.ReadFile(path)
  if err != nil {
    return false, fmt.Errorf("@ttsc/lint fix: read %s: %w", path, err)
  }
  if !bytes.Equal(encodeSourceLike(raw, before), raw) {
    if text, _ := shimvfs.DecodeBytes(string(raw)); text == before {
      return false, fmt.Errorf("@ttsc/lint fix: write %s: its UTF-16 text is malformed", path)
    }
    return false, nil
  }
  err = overwriteSource(path, raw, func(file *os.File) error {
    _, err := file.Write(encodeSourceLike(raw, after))
    return err
  })
  if err != nil {
    return false, fmt.Errorf("@ttsc/lint fix: write %s: %w", path, err)
  }
  return true, nil
}

// overwriteSource replaces old, the bytes of the file at path, with what write
// writes. After a failure the file holds old again.
//
// It writes into the file as gofmt and Prettier do. A rename would give the file
// another owner and other access rights, cut its hard links, replace a link by a
// file and pass by a write protection. Until the file is whole, a copy of old
// survives the end of this process. The copy is kept, and the error names it, only
// when old cannot be put back.
func overwriteSource(path string, old []byte, write func(*os.File) error) error {
  file, err := os.OpenFile(path, os.O_WRONLY, 0)
  if err != nil {
    return err
  }
  backup, err := backUpSource(path, old)
  if err != nil {
    return errors.Join(err, file.Close())
  }
  failure := refill(file, write)
  var lost error
  if failure != nil {
    lost = refill(file, func(file *os.File) error {
      _, err := file.Write(old)
      return err
    })
  }
  // A network drive can refuse the bytes as late as here.
  if lost = errors.Join(lost, file.Close()); lost != nil {
    return fmt.Errorf("%w; its former text is in %s", errors.Join(failure, lost), backup)
  }
  _ = os.Remove(backup)
  return failure
}

// backUpSource copies old, the bytes of the file at path, to a new file and
// returns its name.
//
// The copy lies beside the file, where its name tells what it belongs to. A folder
// can refuse another file, and the name of the source can leave no room for a
// longer one. A fix needs neither, so the copy then lies in the temporary folder
// of the system.
func backUpSource(path string, old []byte) (string, error) {
  name, refused := copySource(filepath.Dir(path), "."+filepath.Base(path)+".ttsc-backup-*", old)
  if refused == nil {
    return name, nil
  }
  name, err := copySource(os.TempDir(), "ttsc-backup-*", old)
  if err != nil {
    return "", errors.Join(refused, err)
  }
  return name, nil
}

// copySource writes old to a new file of folder and returns its name.
func copySource(folder, pattern string, old []byte) (string, error) {
  file, err := os.CreateTemp(folder, pattern)
  if err != nil {
    return "", err
  }
  _, err = file.Write(old)
  if err = errors.Join(err, file.Close()); err != nil {
    return "", errors.Join(err, os.Remove(file.Name()))
  }
  return file.Name(), nil
}

// refill lets write write from the start of file and cuts off what is behind.
func refill(file *os.File, write func(*os.File) error) error {
  if _, err := file.Seek(0, io.SeekStart); err != nil {
    return err
  }
  if err := write(file); err != nil {
    return err
  }
  end, err := file.Seek(0, io.SeekCurrent)
  if err != nil {
    return err
  }
  return file.Truncate(end)
}

// encodeSourceLike encodes text as raw is encoded. It inverts the decoding of
// the compiler's filesystem, which only a byte order mark selects.
func encodeSourceLike(raw []byte, text string) []byte {
  switch {
  case bytes.HasPrefix(raw, []byte{0xFF, 0xFE}):
    return encodeUTF16(raw[:2], binary.LittleEndian, text)
  case bytes.HasPrefix(raw, []byte{0xFE, 0xFF}):
    return encodeUTF16(raw[:2], binary.BigEndian, text)
  case bytes.HasPrefix(raw, []byte{0xEF, 0xBB, 0xBF}):
    return append(slices.Clip(raw[:3]), text...)
  default:
    return []byte(text)
  }
}

func encodeUTF16(mark []byte, order binary.AppendByteOrder, text string) []byte {
  units := utf16.Encode([]rune(text))
  out := make([]byte, 0, len(mark)+2*len(units))
  out = append(out, mark...)
  for _, unit := range units {
    out = order.AppendUint16(out, unit)
  }
  return out
}

// readSourceText reads a file as the compiler does, without its byte order
// mark. An editor's document has none either, so this is the text that LSP
// positions and edits address.
func readSourceText(path string) (string, bool) {
  name, ok := shimtspath.TryRootedFilePathFromAbsolute(path)
  if !ok {
    return "", false
  }
  return osvfs.FS().ReadFile(name)
}
