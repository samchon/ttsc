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
  case host == "", host == "0.0.0.0", host == "::", host == "::1", unitBegins(host, "127.") && unitIsIPv4(host):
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
  if name == "" || name == "localhost" || unitIsIPv4(name) || unitIsIPv6(name) {
    return nil
  }
  return unitAsks(name)
}

// unitIsIPv4 reports whether text is a dotted decimal IPv4 literal without
// leading zeros.
//
//go:linkname unitIsIPv4
func unitIsIPv4(text string) bool {
  parts, index := 0, 0
  for parts < 4 {
    if index >= len(text) {
      return false
    }
    start := index
    value := 0
    for index < len(text) && '0' <= text[index] && text[index] <= '9' {
      if index-start >= 3 {
        return false
      }
      value = value*10 + int(text[index]-'0')
      if value > 255 {
        return false
      }
      index++
    }
    digits := index - start
    if digits == 0 || (digits > 1 && text[start] == '0') {
      return false
    }
    parts++
    if parts < 4 {
      if index >= len(text) || text[index] != '.' {
        return false
      }
      index++
    }
  }
  return index == len(text)
}

// unitIsIPv6 reports whether text is an IPv6 literal, with an optional zone.
//
//go:linkname unitIsIPv6
func unitIsIPv6(text string) bool {
  for index := range len(text) {
    if text[index] == '%' {
      if index == 0 || index+1 >= len(text) {
        return false
      }
      text = text[:index]
      break
    }
  }
  if len(text) < 2 {
    return false
  }
  groups, index := 0, 0
  compressed := false
  if text[0] == ':' {
    if text[1] != ':' {
      return false
    }
    compressed = true
    index = 2
  }
  for index < len(text) {
    if groups >= 8 {
      return false
    }
    hasColon := false
    hasDot := false
    for scan := index; scan < len(text); scan++ {
      if text[scan] == ':' {
        hasColon = true
        break
      }
      if text[scan] == '.' {
        hasDot = true
      }
    }
    if !hasColon && hasDot {
      if groups > 6 || !unitIsIPv4(text[index:]) {
        return false
      }
      groups += 2
      index = len(text)
      break
    }
    start := index
    for index < len(text) && index-start < 4 && unitIsHex(text[index]) {
      index++
    }
    if index == start {
      return false
    }
    groups++
    if index == len(text) {
      break
    }
    if text[index] != ':' {
      return false
    }
    index++
    if index == len(text) {
      return false
    }
    if text[index] == ':' {
      if compressed {
        return false
      }
      compressed = true
      index++
    }
  }
  if compressed {
    return groups < 8
  }
  return groups == 8
}

//go:linkname unitIsHex
func unitIsHex(letter byte) bool {
  return ('0' <= letter && letter <= '9') ||
    ('a' <= letter && letter <= 'f') ||
    ('A' <= letter && letter <= 'F')
}

// unitAsks refuses a question about a name.
//
//go:linkname unitAsks
func unitAsks(name string) error {
  unitRecord("looks up a name: " + name)
  return syscall.EPERM
}
