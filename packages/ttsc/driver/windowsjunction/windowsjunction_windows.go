package windowsjunction

import (
  "encoding/binary"
  "fmt"
  "os"
  "path/filepath"
  "strings"

  "golang.org/x/sys/windows"
)

func create(link, target string) error {
  data, err := mountPoint(target)
  if err != nil {
    return err
  }
  name, err := windows.UTF16PtrFromString(link)
  if err != nil {
    return fmt.Errorf("ttsc: junction %q: %w", link, err)
  }
  if err := os.Mkdir(link, 0o777); err != nil {
    return fmt.Errorf("ttsc: junction: %w", err)
  }
  if err := setReparsePoint(name, data); err != nil {
    _ = os.Remove(link)
    return fmt.Errorf("ttsc: junction %q to %q: %w", link, target, err)
  }
  return nil
}

func setReparsePoint(directory *uint16, data []byte) error {
  handle, err := windows.CreateFile(directory, windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING,
    windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
  if err != nil {
    return err
  }
  defer windows.CloseHandle(handle)
  var returned uint32
  return windows.DeviceIoControl(handle, windows.FSCTL_SET_REPARSE_POINT, &data[0], uint32(len(data)), nil, 0, &returned, nil)
}

// mountPoint is the REPARSE_DATA_BUFFER of a junction to target: an eight-byte
// header, the offsets and byte lengths of two names, then the name the kernel
// opens and the name a listing shows, each ending with a NUL the lengths omit.
func mountPoint(target string) ([]byte, error) {
  absolute, err := filepath.Abs(target)
  if err != nil {
    return nil, fmt.Errorf("ttsc: junction target %q: %w", target, err)
  }
  shown := strings.TrimPrefix(absolute, `\\?\`)
  // Abs drops a final separator, which a link keeps as mklink writes it.
  if target != "" && os.IsPathSeparator(target[len(target)-1]) && !strings.HasSuffix(shown, `\`) {
    shown += `\`
  }
  if len(shown) < 3 || shown[1] != ':' || shown[2] != '\\' {
    return nil, fmt.Errorf("ttsc: junction target %q is not on a local drive", target)
  }
  opened, err := windows.UTF16FromString(`\??\` + shown)
  if err != nil {
    return nil, fmt.Errorf("ttsc: junction target %q: %w", target, err)
  }
  printed, err := windows.UTF16FromString(shown)
  if err != nil {
    return nil, fmt.Errorf("ttsc: junction target %q: %w", target, err)
  }
  names := append(opened, printed...)
  if 16+2*len(names) > windows.MAXIMUM_REPARSE_DATA_BUFFER_SIZE {
    return nil, fmt.Errorf("ttsc: junction target %q is too long", target)
  }
  data := binary.LittleEndian.AppendUint32(nil, windows.IO_REPARSE_TAG_MOUNT_POINT)
  for _, value := range []int{
    8 + 2*len(names), 0,
    0, 2 * (len(opened) - 1),
    2 * len(opened), 2 * (len(printed) - 1),
  } {
    data = binary.LittleEndian.AppendUint16(data, uint16(value))
  }
  for _, unit := range names {
    data = binary.LittleEndian.AppendUint16(data, unit)
  }
  return data, nil
}
