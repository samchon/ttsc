import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import platformPackage from "../packages/ttsc/build/platform-package.cjs";

// Guards the Go unit tests in the functions of the standard library and of
// golang.org/x/sys that reach real time, other machines, programs and files. A
// guarded function asks the code of config/go-unit-guard/os, which joins package
// os and records what a unit test may not do with its callers. As the test binary
// ends, it prints them and fails.
//
// golang.org/x/sys has far more such functions than this repository uses. So
// config/go-unit-guard/check refuses code that names another function than the
// guarded ones and those that do nothing of this kind.
//
// Only the linker gets the guarded packages, in place of the plain ones. Given
// to the compiler, they would compile the TypeScript compiler and every other
// package a second time. The linker compares what importers know of a package
// with the package it gets, functions copied into the importers included. So a
// guard that some compiled code would pass by fails the link.
const root = fileURLToPath(new URL("../", import.meta.url));
const sources = path.join(root, "config", "go-unit-guard");
const windows = process.platform === "win32";
const linux = process.platform === "linux";
// The package of golang.org/x/sys for this system.
const native = `golang.org/x/sys/${windows ? "windows" : "unix"}`;

// The functions of the guard in package os that each other package declares.
const QUESTIONS = {
  runtime: [
    "unitRecord(what string)",
    "unitHold(now, when int64) int64",
    "unitEnds(when int64)",
  ],
  syscall: [
    "unitStarts(program string) error",
    ...(windows ? [] : ["unitWrites(op, name string, follow bool) error"]),
    ...(linux
      ? ["unitWritesAt(op string, from int, name string, follow bool) error"]
      : []),
  ],
  net: [
    "unitConnects(network, address string) error",
    "unitResolves(name string) error",
    "unitAsks(name string) error",
  ],
  [native]: [
    "unitHold(now, when int64) int64",
    "unitEnds(when int64)",
    "unitWrites(op, name string, follow bool) error",
    ...(windows ? ["unitStarts(program string) error"] : []),
    ...(linux
      ? ["unitWritesAt(op string, from int, name string, follow bool) error"]
      : []),
  ],
};

const hold = "when = unitHold(nanotime(), when)";
const refuse = (question, results = "err") =>
  `if err := ${question}; err != nil { return ${results} }`;
// Package os returns the error it always returns for a path.
const refuseWrite = (op, name, follow = false) =>
  refuse(
    `unitWrites("${op}", ${name}, ${follow})`,
    `&PathError{Op: "${op}", Path: ${name}, Err: err}`,
  );
const refuseOpen = (folder) =>
  `if flag&(O_WRONLY|O_RDWR|O_APPEND|O_CREATE|O_TRUNC) != 0 { ${refuse(
    `unitWrites("open", ${folder}, true)`,
    'nil, &PathError{Op: "open", Path: name, Err: err}',
  )} }`;
// No name in a root leaves its folder, so that folder decides.
const refuseRoot = (op) => refuse(`unitWrites("${op}", r.Name(), true)`);
// A wait of the system has a limit of its own, which no timer of Go knows. It is
// held as a timer is, and only a wait that reached its limit is a deed. So one
// guard stands before the wait and another before the function returns.
const refuseLimit = (limit, reached) => [
  `${limit}, held := unitLimit(${limit})`,
  `if ${reached} { unitEnds(held) }`,
];

// The functions of golang.org/x/sys that this repository uses for such deeds.
const nativeHooksOf = (architecture) =>
  windows
    ? {
        [`${native}/zsyscall_windows.go`]: {
          "CreateFile(name *uint16, access uint32, mode uint32, sa *SecurityAttributes, createmode uint32, attrs uint32, templatefile Handle) (handle Handle, err error)":
            refuse(
              "unitOpens(name, access, createmode, attrs)",
              "InvalidHandle, err",
            ),
          "NtCreateFile(handle *Handle, access uint32, oa *OBJECT_ATTRIBUTES, iosb *IO_STATUS_BLOCK, allocationSize *int64, attributes uint32, share uint32, disposition uint32, options uint32, eabuffer uintptr, ealength uint32) (ntstatus error)":
            refuse("unitOpensNative(oa, access, disposition, options)"),
          "SetFileInformationByHandle(handle Handle, class uint32, inBuffer *byte, inBufferLen uint32) (err error)":
            refuse("unitRenames(class, inBuffer)"),
          "SetNamedSecurityInfo(objectName string, objectType SE_OBJECT_TYPE, securityInformation SECURITY_INFORMATION, owner *SID, group *SID, dacl *ACL, sacl *ACL) (ret error)": `if objectType == SE_FILE_OBJECT { ${refuse('unitWrites("protect", objectName, true)')} }`,
          "CreateProcess(appName *uint16, commandLine *uint16, procSecurity *SecurityAttributes, threadSecurity *SecurityAttributes, inheritHandles bool, creationFlags uint32, env *uint16, currentDir *uint16, startupInfo *StartupInfo, outProcInfo *ProcessInformation) (err error)":
            refuse("unitRuns(appName, commandLine)"),
          "WaitForSingleObject(handle Handle, waitMilliseconds uint32) (event uint32, err error)":
            refuseLimit("waitMilliseconds", "event == uint32(WAIT_TIMEOUT)"),
          "GetQueuedCompletionStatus(cphandle Handle, qty *uint32, key *uintptr, overlapped **Overlapped, timeout uint32) (err error)":
            refuseLimit("timeout", "err == WAIT_TIMEOUT"),
        },
      }
    : linux
      ? {
          [`${native}/zsyscall_linux.go`]: {
            "openat(dirfd int, path string, flags int, mode uint32) (fd int, err error)": `if flags&(O_WRONLY|O_RDWR|O_APPEND|O_CREAT|O_TRUNC) != 0 { ${refuse('unitWritesAt("open", dirfd, path, true)', "-1, err")} }`,
            "Mknodat(dirfd int, path string, mode uint32, dev int) (err error)":
              refuse('unitWritesAt("mknod", dirfd, path, false)'),
            "ppoll(fds *PollFd, nfds int, timeout *Timespec, sigmask *Sigset_t) (n int, err error)":
              refuseLimit("timeout", "n == 0 && err == nil"),
          },
        }
      : {
          [`${native}/zsyscall_darwin_${architecture}.go`]: {
            "Open(path string, mode int, perm uint32) (fd int, err error)": `if mode&(O_WRONLY|O_RDWR|O_APPEND|O_CREAT|O_TRUNC) != 0 { ${refuse('unitWrites("open", path, true)', "-1, err")} }`,
            "Mkfifo(path string, mode uint32) (err error)": refuse(
              'unitWrites("mkfifo", path, false)',
            ),
            // Without room for an event, it only registers and returns.
            "kevent(kq int, change unsafe.Pointer, nchange int, event unsafe.Pointer, nevent int, timeout *Timespec) (n int, err error)":
              refuseLimit("timeout", "nevent != 0 && n == 0 && err == nil"),
            "poll(fds *PollFd, nfds int, timeout int) (n int, err error)": [
              "held := unitHold(0, int64(timeout)*1_000_000); timeout = int(held / 1_000_000)",
              "if n == 0 && err == nil { unitEnds(held) }",
            ],
          },
        };

// Each entry names a function of the standard library and the code it begins
// with, or a line and the code after it. The code joins that line, because
// importers know line numbers. The compiler copies a short function into its
// callers. Where one does the deed, the function below it asks instead, which
// differs by system.
const hooksOf = (architecture) => ({
  "runtime/time.go": {
    "timeSleep(ns int64)":
      'if ns > 0 && getg().bubble == nil { unitRecord("waits for real time") }',
    "\tt := new(timeTimer)": `if getg().bubble == nil { ${hold} }`,
    "resetTimer(t *timeTimer, when, period int64) bool": `if !t.isFake { ${hold} }`,
    "(t *timer) unlockAndRun(now int64, bubble *synctestBubble)":
      "if bubble == nil { unitEnds(t.when) }",
  },
  // A connection has no other clock than the real one, also in a bubble.
  "runtime/netpoll.go": {
    "\t\td += nanotime()": "d = unitHold(nanotime(), d)",
  },
  ...(windows
    ? {
        "syscall/exec_windows.go": {
          "StartProcess(argv0 string, argv []string, attr *ProcAttr) (pid int, handle uintptr, err error)":
            refuse("unitStarts(argv0)", "0, 0, err"),
        },
      }
    : {
        "syscall/exec_unix.go": {
          "forkExec(argv0 string, argv []string, attr *ProcAttr) (pid int, err error)":
            refuse("unitStarts(argv0)", "0, err"),
          "Exec(argv0 string, argv []string, envv []string) (err error)":
            refuse("unitStarts(argv0)"),
        },
        [`syscall/zsyscall_${process.platform}_${architecture}.go`]: linux
          ? {
              "Mkdirat(dirfd int, path string, mode uint32) (err error)":
                refuse('unitWritesAt("mkdir", dirfd, path, false)'),
              "fchmodat(dirfd int, path string, mode uint32) (err error)":
                refuse('unitWritesAt("chmod", dirfd, path, true)'),
              "Fchownat(dirfd int, path string, uid int, gid int, flags int) (err error)":
                refuse('unitWritesAt("chown", dirfd, path, false)'),
              "linkat(olddirfd int, oldpath string, newdirfd int, newpath string, flags int) (err error)":
                [
                  refuse('unitWritesAt("link", olddirfd, oldpath, false)'),
                  refuse('unitWritesAt("link", newdirfd, newpath, false)'),
                ].join("; "),
              "symlinkat(oldpath string, newdirfd int, newpath string) (err error)":
                refuse('unitWritesAt("symlink", newdirfd, newpath, false)'),
              "Truncate(path string, length int64) (err error)": refuse(
                'unitWrites("truncate", path, true)',
              ),
            }
          : {
              "Mkdir(path string, mode uint32) (err error)": refuse(
                'unitWrites("mkdir", path, false)',
              ),
              "Chmod(path string, mode uint32) (err error)": refuse(
                'unitWrites("chmod", path, true)',
              ),
              "Chown(path string, uid int, gid int) (err error)": refuse(
                'unitWrites("chown", path, true)',
              ),
              "Lchown(path string, uid int, gid int) (err error)": refuse(
                'unitWrites("lchown", path, false)',
              ),
              "Link(path string, link string) (err error)": [
                refuse('unitWrites("link", path, false)'),
                refuse('unitWrites("link", link, false)'),
              ].join("; "),
              "Symlink(path string, link string) (err error)": refuse(
                'unitWrites("symlink", link, false)',
              ),
              "Truncate(path string, length int64) (err error)": refuse(
                'unitWrites("truncate", path, true)',
              ),
            },
      }),
  "net/sock_posix.go": {
    "socket(ctx context.Context, net string, family, sotype, proto int, ipv6only bool, laddr, raddr sockaddr, ctrlCtxFn func(context.Context, string, string, syscall.RawConn) error) (fd *netFD, err error)": `if raddr != nil { ${refuse("unitConnects(raddr.Network(), raddr.String())", "nil, err")} }`,
  },
  "net/udpsock_posix.go": {
    "(c *UDPConn) writeTo(b []byte, addr *UDPAddr) (int, error)": refuse(
      'unitConnects("udp", addr.String())',
      "0, err",
    ),
    "(c *UDPConn) writeToAddrPort(b []byte, addr netip.AddrPort) (int, error)":
      refuse('unitConnects("udp", addr.String())', "0, err"),
    "(c *UDPConn) writeMsg(b, oob []byte, addr *UDPAddr) (n, oobn int, err error)":
      refuse('unitConnects("udp", addr.String())', "0, 0, err"),
    "(c *UDPConn) writeMsgAddrPort(b, oob []byte, addr netip.AddrPort) (n, oobn int, err error)": `if addr.IsValid() { ${refuse('unitConnects("udp", addr.String())', "0, 0, err")} }`,
  },
  "net/iprawsock_posix.go": {
    "(c *IPConn) writeTo(b []byte, addr *IPAddr) (int, error)": refuse(
      'unitConnects("ip", addr.String())',
      "0, err",
    ),
    "(c *IPConn) writeMsg(b, oob []byte, addr *IPAddr) (n, oobn int, err error)":
      refuse('unitConnects("ip", addr.String())', "0, 0, err"),
  },
  "net/lookup.go": {
    "(r *Resolver) LookupHost(ctx context.Context, host string) (addrs []string, err error)":
      refuse("unitResolves(host)", "nil, err"),
    "(r *Resolver) lookupIPAddr(ctx context.Context, network, host string) ([]IPAddr, error)":
      refuse("unitResolves(host)", "nil, err"),
    "(r *Resolver) LookupCNAME(ctx context.Context, host string) (string, error)":
      refuse("unitAsks(host)", '"", err'),
    "(r *Resolver) LookupSRV(ctx context.Context, service, proto, name string) (string, []*SRV, error)":
      refuse("unitAsks(name)", '"", nil, err'),
    "(r *Resolver) LookupMX(ctx context.Context, name string) ([]*MX, error)":
      refuse("unitAsks(name)", "nil, err"),
    "(r *Resolver) LookupNS(ctx context.Context, name string) ([]*NS, error)":
      refuse("unitAsks(name)", "nil, err"),
    ...(windows
      ? {}
      : {
          "(r *Resolver) goLookupTXT(ctx context.Context, name string) ([]string, error)":
            refuse("unitAsks(name)", "nil, err"),
        }),
    "(r *Resolver) LookupAddr(ctx context.Context, addr string) ([]string, error)":
      refuse("unitAsks(addr)", "nil, err"),
  },
  ...(windows
    ? {
        "net/lookup_windows.go": {
          "(r *Resolver) lookupTXT(ctx context.Context, name string) ([]string, error)":
            refuse("unitAsks(name)", "nil, err"),
        },
      }
    : {}),
  "os/file.go": {
    "OpenFile(name string, flag int, perm FileMode) (*File, error)":
      refuseOpen("name"),
    ...(windows
      ? {
          "Mkdir(name string, perm FileMode) error": refuseWrite(
            "mkdir",
            "name",
          ),
        }
      : {}),
  },
  "os/file_posix.go": {
    "Chtimes(name string, atime time.Time, mtime time.Time) error": refuseWrite(
      "chtimes",
      "name",
      true,
    ),
    ...(windows
      ? {
          "chmod(name string, mode FileMode) error": refuseWrite(
            "chmod",
            "name",
            true,
          ),
        }
      : {}),
  },
  [windows ? "os/file_windows.go" : "os/file_unix.go"]: {
    "Remove(name string) error": refuseWrite("remove", "name"),
    "rename(oldname, newname string) error": [
      refuseWrite("rename", "oldname"),
      refuseWrite("rename", "newname"),
    ].join("; "),
    ...(windows
      ? {
          "Truncate(name string, size int64) error": refuseWrite(
            "truncate",
            "name",
            true,
          ),
          // A second name of a file elsewhere would open it to every write.
          "Link(oldname, newname string) error": [
            refuseWrite("link", "oldname"),
            refuseWrite("link", "newname"),
          ].join("; "),
          "Symlink(oldname, newname string) error": refuseWrite(
            "symlink",
            "newname",
          ),
        }
      : {}),
  },
  "os/removeall_at.go": {
    "removeAll(path string) error": refuseWrite("removeall", "path"),
  },
  "os/root_openat.go": {
    "rootChmod(r *Root, name string, mode FileMode) error": refuseRoot("chmod"),
    "rootChown(r *Root, name string, uid, gid int) error": refuseRoot("chown"),
    "rootLchown(r *Root, name string, uid, gid int) error":
      refuseRoot("lchown"),
    "rootChtimes(r *Root, name string, atime time.Time, mtime time.Time) error":
      refuseRoot("chtimes"),
    "rootMkdir(r *Root, name string, perm FileMode) error": refuseRoot("mkdir"),
    "rootMkdirAll(r *Root, fullname string, perm FileMode) error":
      refuseRoot("mkdir"),
    "rootRemove(r *Root, name string) error": refuseRoot("remove"),
    "rootRemoveAll(r *Root, name string) error": refuseRoot("removeall"),
    "rootRename(r *Root, oldname, newname string) error": refuseRoot("rename"),
    "rootLink(r *Root, oldname, newname string) error": refuseRoot("link"),
  },
  [windows ? "os/root_windows.go" : "os/root_unix.go"]: {
    "rootSymlink(r *Root, oldname, newname string) error":
      refuseRoot("symlink"),
    "rootOpenFileNolog(root *Root, name string, flag int, perm FileMode) (*File, error)":
      refuseOpen("root.Name()"),
  },
  // A test binary ends here, after the last test and the cleanup of TestMain.
  "os/proc.go": { "Exit(code int)": "code = unitJudge(code)" },
});

/**
 * Compile the guarded packages for the Go tests of this run and return the
 * arguments that make `go test` link them.
 */
export async function prepareGoUnitGuard() {
  const folder = path.join(root, "node_modules", ".cache", "ttsc-go-unit");
  fs.mkdirSync(folder, { recursive: true });
  const { GOARCH, GOROOT, GOVERSION } = JSON.parse(
    await go("go", ["env", "-json", "GOARCH", "GOROOT", "GOVERSION"]),
  );

  // Go replaces no file below its module cache, where it also puts a toolchain
  // that it downloaded. A link outside of it names the same files.
  const goroot = path.join(folder, GOVERSION);
  const relink = (link, target) => {
    if (fs.lstatSync(link, { throwIfNoEntry: false })) fs.unlinkSync(link);
    fs.symlinkSync(target, link, "junction");
  };
  relink(goroot, GOROOT);
  // golang.org/x/sys lies in the module cache too. This module names it by such a
  // link and has the version of the workspace. A test that links another version
  // fails its link.
  const [version, cached] = (
    await go("go", [
      "list",
      "-f",
      "{{.Module.Version}}\n{{.Module.Dir}}",
      native,
    ])
  ).split(/\r?\n/);
  const module = path.join(folder, "module");
  fs.mkdirSync(module, { recursive: true });
  relink(path.join(module, "sys"), cached);
  fs.writeFileSync(
    path.join(module, "go.mod"),
    [
      "module guard",
      `go ${GOVERSION.slice(2)}`,
      `require golang.org/x/sys ${version}`,
      "replace golang.org/x/sys => ./sys",
      "",
    ].join("\n"),
  );

  const replacements = {};
  const place = (name) =>
    name.startsWith("golang.org/x/")
      ? path.join(module, name.slice("golang.org/x/".length))
      : path.join(goroot, "src", name);
  const add = (name, text) => {
    const file = path.join(folder, name.replaceAll("/", "-"));
    fs.writeFileSync(file, text);
    replacements[place(name)] = file;
  };
  for (const [name, functions] of Object.entries({
    ...hooksOf(GOARCH),
    ...nativeHooksOf(GOARCH),
  })) {
    let text = fs.readFileSync(place(name), "utf8");
    for (const [start, code] of Object.entries(functions)) {
      const line = start.startsWith("\t") ? start : `func ${start} {`;
      const parts = text.split(`\n${line}\n`);
      const [first, last] = [code].flat();
      const end = "\n\treturn\n}\n";
      const returned = parts.at(-1).indexOf(end);
      if (parts.length !== 2 || (last && returned < 0))
        throw new Error(
          `${name} of ${GOVERSION} has ${parts.length - 1} lines "${line.trim()}"${last ? `, ${returned < 0 ? "without" : "with"} a return at the end` : ""}. Name in config/go-unit-guard.mjs what took its place.`,
        );
      if (last)
        parts[1] = `${parts[1].slice(0, returned)}\n\t${last}; return\n}\n${parts[1].slice(returned + end.length)}`;
      text = parts.join(`\n${line}${line.endsWith("{") ? "" : ";"} ${first}\n`);
    }
    add(name, text);
  }
  // Every test links package os. Importers know what a package imports and the
  // numbers of its functions and types, so a package of its own for the guard, or
  // a function that takes a number, would show. They also know which arguments a
  // function keeps, so the guard promises the other packages to keep none.
  for (const name of ["os", native]) {
    const own = path.join(sources, path.basename(name));
    for (const file of fs.readdirSync(own))
      add(`${name}/${file}`, fs.readFileSync(path.join(own, file), "utf8"));
  }
  for (const [name, questions] of Object.entries(QUESTIONS))
    add(
      `${name}/unit_guard.go`,
      [
        `package ${path.basename(name)}`,
        'import _ "unsafe"',
        ...questions.flatMap((question) => {
          const asked = question.slice(0, question.indexOf("("));
          return [
            `//go:linkname ${asked} os.${asked}`,
            "//go:noescape",
            `func ${question}`,
          ];
        }),
        "",
      ].join("\n"),
    );
  const overlay = path.join(folder, "overlay.json");
  fs.writeFileSync(overlay, JSON.stringify({ Replace: replacements }));

  // Go hands arguments that are too long for the system over in a file, but only
  // to a program that has the name of one of its tools.
  const link = path.join(folder, windows ? "link.exe" : "link");
  const guarded = path.join(folder, "importcfg");
  const [archives] = await Promise.all([
    // The program `go` could start another toolchain, which would find its own
    // files again instead of those behind the link.
    go(
      path.join(goroot, "bin", windows ? "go.exe" : "go"),
      [
        "list",
        ...platformPackage.COMPILE.flags,
        "-overlay",
        overlay,
        "-export",
        "-f",
        "packagefile {{.ImportPath}}={{.Export}}",
        "os",
        ...Object.keys(QUESTIONS),
      ],
      { GOROOT: goroot, GOTOOLCHAIN: "local", GOWORK: "off" },
      module,
    ),
    go(
      "go",
      ["build", ...platformPackage.COMPILE.flags, "-o", link, "./link"],
      { GOWORK: "off" },
      sources,
    ),
  ]);
  // Go says nothing about a replacement whose path it does not meet, and would
  // hand over the plain package. A guarded one names functions of the guard.
  for (const line of archives.trim().split(/\r?\n/)) {
    const [name, archive] = line.slice("packagefile ".length).split("=");
    if (!fs.readFileSync(archive).includes("os.unit"))
      throw new Error(
        `${GOVERSION} compiled ${name} without the guard of the unit tests. See how config/go-unit-guard.mjs names the files it replaces.`,
      );
  }
  fs.writeFileSync(guarded, archives.replaceAll("\r", ""));
  return [
    "-toolexec",
    // Go splits the value itself, without a shell.
    [link, guarded]
      .map((word) => JSON.stringify(word.replaceAll(path.sep, "/")))
      .join(" "),
  ];
}

/**
 * Compile the program that checks the source of the packages and return its
 * path. Its arguments are those of `go list`.
 */
export async function prepareGoUnitCheck() {
  const folder = path.join(root, "node_modules", ".cache", "ttsc-go-unit");
  fs.mkdirSync(folder, { recursive: true });
  const program = path.join(folder, windows ? "check.exe" : "check");
  await go(
    "go",
    ["build", ...platformPackage.COMPILE.flags, "-o", program, "./check"],
    { GOWORK: "off" },
    sources,
  );
  return program;
}

async function go(command, args, environment, folder = root) {
  const { stdout } = await promisify(execFile)(command, args, {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, ...platformPackage.COMPILE.env, ...environment },
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}
