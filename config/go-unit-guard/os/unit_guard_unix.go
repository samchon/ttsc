//go:build unix

package os

import (
  "runtime"
  "syscall"
  _ "unsafe"
)

const unitFolds = runtime.GOOS == "darwin"

// unitWritesAt judges a name that a system call reads from an open folder. Only
// os.Root opens one, and its own functions ask about that folder.
//
//go:linkname unitWritesAt
func unitWritesAt(op string, from int, name string, follow bool) error {
  const currentFolder = -100
  if from != currentFolder && name != "" && name[0] != '/' {
    return nil
  }
  return unitWrites(op, name, follow)
}

// unitPhysical returns the absolute path of a name with every link in it
// followed, or nothing for a device, which keeps no file.
//
//go:linkname unitPhysical
func unitPhysical(folder, name string, follow bool) string {
  if name == "/dev/null" {
    return ""
  }
  if name[0] != '/' {
    current, err := syscall.Getwd()
    if err != nil {
      return name
    }
    name = current + "/" + name
  }
  place, rest := "", name
  // Nothing above the temporary folder is a link, and most writes are in it.
  if size := len(folder); size != 0 && len(name) > size && name[size] == '/' && name[:size] == folder {
    place, rest = name[:size], name[size:]
  }
  for links := 0; ; {
    for rest != "" && rest[0] == '/' {
      rest = rest[1:]
    }
    if rest == "" {
      if place == "" {
        return "/"
      }
      return place
    }
    end := 0
    for end < len(rest) && rest[end] != '/' {
      end++
    }
    part := rest[:end]
    rest = rest[end:]
    if part == "." {
      continue
    }
    if part == ".." {
      for place != "" {
        last := place[len(place)-1]
        place = place[:len(place)-1]
        if last == '/' {
          break
        }
      }
      continue
    }
    next := place + "/" + part
    if (follow || rest != "") && links < 255 {
      if target := unitLink(next); target != "" {
        links++
        if target[0] == '/' {
          place = ""
        }
        rest = target + rest
        continue
      }
    }
    place = next
  }
}

//go:linkname unitLink
func unitLink(name string) string {
  buffer := make([]byte, 4096)
  size, err := syscall.Readlink(name, buffer)
  if err != nil || size <= 0 {
    return ""
  }
  return string(buffer[:size])
}
