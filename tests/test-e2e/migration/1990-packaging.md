# Installed SDK and consumer matrix

The candidate runner owns the packed SDK check in campaign #1979 and issue #1990. `TTSC_BOUNDARY_NODE_VERSION` carries the exact requested `setup-node` release. The runner compares it with the Node that executes the packed installation and records the actual host and revision. The Linux arm64 request also has to match `ttsc`'s declared Node floor. CI chooses the latest stable release for macOS from the release index.

| Cell | Node | Packed consumer |
| --- | --- | --- |
| `win32-x64` | 24.x | TypeScript 7.0, Windows junction and native command paths |
| `linux-arm64` | Floor | TypeScript 7.0, arm64 execution and Linux watch backend |
| `darwin-arm64` | Latest stable | TypeScript 7.0, installed macOS compiler and watch |
| `linux-x64-typescript-7.1` | 24.x | 7.0 and independently installed 7.1 alias |

Each cell packs the SDK, Graph client and their two native packages once. One root install owns the default compiler, server, bundled Go, Graph and runtime exports. Both the root dependency declarations and nested optional overrides select the local tarballs. The verifier compares locators to the physical direct dependencies and hashes the installed binaries against the built inputs. Compiler-target checks share the root archives and prepare one leaf that declares TypeScript 6 and the pinned 7.1 native alias. The workspace remains on its 7.0 toolchain. Selected domain cases use their own fixtures when they need different packages or native lifetimes.

## Assertion ownership

| Legacy installed observation | Candidate owner or rehearsal disposition |
| --- | --- |
| Root temporary directory identity | `packaging.install` |
| Required SDK and both platform optional edges | `packaging.install` |
| Compiler, server, bundled Go, default Graph realpath, device and inode | `packaging.native-identity` |
| Exact producer bytes for the four default binaries | `packaging.native-identity` |
| Different existing binary and missing package resolution controls | `packaging.reject-candidate` |
| Windows path as data in the native junction helper | `packaging.windows-junction-go` |
| Windows `ttsx` junction and emitted directory layout | `packaging.windows-runtime-junction` |
| Windows short cwd cache and emit paths | `packaging.windows-short-cwd` |
| Windows editor install and server command arguments | `packaging.windows-editor-install-shim`, `packaging.windows-editor-server-shim` |
| Ordinary volume compiler case-only import | `packaging.compiler-volume-case` |
| Installed snapshot merge with real identities | `packaging.snapshot-merge` |
| Installed absent path spelling defaults | `packaging.path-identity` |
| Ordinary and Windows sensitive directory keys | `packaging.directory-case` |
| Rename while a reader holds a build generation | `packaging.lock-retirement` |
| Resident child and inherited pipe closure | `packaging.resident-lifetime` |
| Graph line-peer closure and retained pipe state | `graph.native-lifetimes` |
| Nightly identity against the 7.1 target's checked-in Go pin | `packaging.typescript-targets` |
| Two native plugin target builds and no additional warm build | `packaging.typescript-targets` |
| Installed bounded SDK witness, descriptor reproof, wrong Go module rejection | `packaging.typescript-targets` |
| Project-local compiler path, authored TS2322 and emitted value | `packaging.compiler-outputs` |
| Native publisher refuses the 7.1 target's injected Go flags | `packaging.publisher-refusal-7.1` |
| Packed producer versions, dump provenance and 7.1 executable hash | `packaging.graph-producers` |
| Actual installed Node runtime entries and shared completed emit | `runtime.installed` |
| Published unplugin ESM/CJS and declarations | `packaging.unplugin-declarations` |
| Explicit unsupported Evidence backend | `evidence.backend` planned skip on the 7.1 consumer cell |

The installed candidate runs compiler and Graph selection once with both target leaves. The 7.1 leaf supplies the installed runtime, LSP, native unplugin envelope, Vite alias and utility checks. Graph transport uses the verified 7.1 producer. Workspace adapter checks build on 7.0. Further 7.1 workspace-wide behavior remains covered by the legacy lane during rehearsal and has no owner after cutover, as [accepted](1991-cutover.md#retained-legacy-owners). The direct 7.1 Go population and the second-SDK build proof remain independently scheduled.

The declaration case extracts one additional archive in each SDK cell. Both Node module forms and all four type checks use its files and the existing installed `ttsc` peer. NodeNext and Bundler use the cell's selected native compiler. The legacy compiler repeats NodeNext and verifies the Node10 deep options import.

On Windows with Node 24.18.0, the standalone declaration case passed both runtime loads and all four compiler calls in 138 seconds. That run packed both archives. The shared installed peer, selected 7.1 compiler and remaining hosts require candidate CI receipts.

The first Windows candidate spent about eight minutes waiting for registry metadata for the Linux arm Graph package. The SDK fixture now omits out-of-cell native packages from resolution and keeps the exact local tarball overrides for its two current-host optional edges. A fresh Windows pack and install with pnpm 12.18.0 verified all four binary hashes, the negative locator controls and the omitted lockfile entries in 35.1 seconds. Local pnpm 10.6.4 also verified the hashes and omitted Linux arm entry. Its install step took 46.1 seconds, including two unrelated registry retries. Hosted measurements still need a paired observation. [Windows candidate](https://github.com/samchon/ttsc/actions/runs/47197195474/job/144578479128)

A missing selected runtime or unexpected absence of an awaited case prohibits a `complete` receipt. Windows short-cwd records a skip when the volume has no 8.3 alias. Compiler archive loans bind the SDK root install and Evidence backend to the same exact packed bytes. The archives and candidate root close after both readers settle.

The candidate JSONL records actual pack and install counts, native binary paths and hashes, compiler builds and the nightly `gitHead`. Compare it against the same-head legacy artifacts before removal. The latest stable and Linux arm64 cells require their real runners.
