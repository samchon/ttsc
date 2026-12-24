import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import platformPackage from "../packages/ttsc/build/platform-package.cjs";

// Guards the Go unit tests in the functions of the standard library that reach
// real time, other machines, programs and files. A guarded function asks the
// code of config/go-unit-guard/os, which joins package os and records what a
// unit test may not do with its callers. As the test binary ends, it prints them
// and fails.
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

// The functions of the guard that each other package declares.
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
  if (fs.lstatSync(goroot, { throwIfNoEntry: false })) fs.unlinkSync(goroot);
  fs.symlinkSync(GOROOT, goroot, "junction");

  const replacements = {};
  const add = (name, text) => {
    const file = path.join(folder, name.replaceAll("/", "-"));
    fs.writeFileSync(file, text);
    replacements[path.join(goroot, "src", name)] = file;
  };
  for (const [name, functions] of Object.entries(hooksOf(GOARCH))) {
    let text = fs.readFileSync(path.join(goroot, "src", name), "utf8");
    for (const [place, code] of Object.entries(functions)) {
      const line = place.startsWith("\t") ? place : `func ${place} {`;
      const parts = text.split(`\n${line}\n`);
      if (parts.length !== 2)
        throw new Error(
          `${name} of ${GOVERSION} has ${parts.length - 1} lines "${line.trim()}". Name in config/go-unit-guard.mjs what took its place.`,
        );
      text = parts.join(`\n${line}${line.endsWith("{") ? "" : ";"} ${code}\n`);
    }
    add(name, text);
  }
  // Every test links package os. Importers know what a package imports and the
  // numbers of its functions and types, so a package of its own for the guard, or
  // a function that takes a number, would show. They also know which arguments a
  // function keeps, so the guard promises the other packages to keep none.
  for (const file of fs.readdirSync(path.join(sources, "os")))
    add(`os/${file}`, fs.readFileSync(path.join(sources, "os", file), "utf8"));
  for (const [name, questions] of Object.entries(QUESTIONS))
    add(
      `${name}/unit_guard.go`,
      [
        `package ${name}`,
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
      { GOROOT: goroot, GOTOOLCHAIN: "local" },
    ),
    go("go", [
      "build",
      ...platformPackage.COMPILE.flags,
      "-o",
      link,
      path.join(sources, "link", "main.go"),
    ]),
  ]);
  fs.writeFileSync(guarded, archives.replaceAll("\r", ""));
  return [
    "-toolexec",
    // Go splits the value itself, without a shell.
    [link, guarded]
      .map((word) => JSON.stringify(word.replaceAll(path.sep, "/")))
      .join(" "),
  ];
}

async function go(command, args, environment) {
  const { stdout } = await promisify(execFile)(command, args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...platformPackage.COMPILE.env, ...environment },
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}
