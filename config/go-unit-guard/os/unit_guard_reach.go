package os

import (
  "syscall"
  _ "unsafe"
)

// unitStarts refuses a program. A unit test proves a decision in process, and one
// that starts Go, Node or a built host belongs to the E2E suite.
//
//go:linkname unitStarts
func unitStarts(program string) error {
  unitRecord("starts a program: " + program)
  return syscall.EPERM
}

// unitConnects refuses the address of another machine, written as package net
// writes it. A test may serve itself on the loopback interface, which an
// unspecified address means here too, and through a socket in a folder.
//
//go:linkname unitConnects
func unitConnects(network, address string) error {
  if unitBegins(network, "unix") || address == "<nil>" {
    return nil
  }
  host := address
  if network != "ip" {
    for end := len(host) - 1; end >= 0; end-- {
      if host[end] == ':' {
        host = host[:end]
        break
      }
    }
  }
  if len(host) > 1 && host[0] == '[' {
    host = host[1 : len(host)-1]
  }
  switch {
  case host == "", host == "0.0.0.0", host == "::", host == "::1", unitBegins(host, "127."):
    return nil
  }
  unitRecord("connects to another machine: " + network + " " + address)
  return syscall.EPERM
}

// unitResolves refuses a name whose address another machine would tell. An
// address needs no other machine.
//
//go:linkname unitResolves
func unitResolves(name string) error {
  if name == "" || name == "localhost" {
    return nil
  }
  for index := range len(name) {
    if name[index] == ':' {
      return nil
    }
  }
  if last := name[len(name)-1]; '0' <= last && last <= '9' {
    return nil
  }
  return unitAsks(name)
}

// unitAsks refuses a question about a name.
//
//go:linkname unitAsks
func unitAsks(name string) error {
  unitRecord("looks up a name: " + name)
  return syscall.EPERM
}
