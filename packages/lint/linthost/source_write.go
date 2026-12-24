package linthost

import (
  "bytes"
  "encoding/binary"
  "fmt"
  "os"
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
  if err := os.WriteFile(path, encodeSourceLike(raw, after), 0o644); err != nil {
    return false, fmt.Errorf("@ttsc/lint fix: write %s: %w", path, err)
  }
  return true, nil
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
