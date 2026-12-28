# ttsc performance benchmark runner

Clone-based, reproducible matrix benchmark of the `ttsc` toolchain against stock `tsc`, `eslint`, and `prettier` across real-world TypeScript projects.

This README is the runner reference. For published numbers and result interpretation, including build vs type-check vs lint vs format comparisons, multi-threaded vs single-threaded analysis, and per-fixture commentary, see https://ttsc.dev/benchmark (source: `website/src/content/docs/benchmark/performance.mdx`).

The AI-agent graph benchmark is a separate package, `benchmarks/graph`.

## Quickstart

Prereq: `pnpm install` at the workspace root so the local `ttsc` workspace can be built and packed into tarballs.

```bash
pnpm --dir benchmarks/performance run start                        # full sweep
pnpm --dir benchmarks/performance run lint                         # lint comparison only
pnpm --dir benchmarks/performance run format                       # format comparison only
pnpm --dir benchmarks/performance run ttsc-build                   # ttsc build only
pnpm --dir benchmarks/performance run start -- --project=vue       # one fixture
pnpm --dir benchmarks/performance run start -- --setup-only        # clone + install, no measurement
pnpm --dir benchmarks/performance run start -- --list              # print the cell grid and exit
pnpm --dir benchmarks/performance run start -- --verbose           # tee child stdio for debugging
```

## Layout

- `src/executable/`: Short, export-free CLI bootstraps.
- `src/`: Equal-named `TtscBenchmarkPerformance*` reusable modules plus the shared `TtscBenchmarkConstant` and `TtscBenchmarkObject` helpers.
- `src/structures/`: Equal-named `ITtscBenchmarkPerformance*` data contracts.
- `.work/`: Generated reports, clones, checkpoints, and temporary state.

Each executable imports exactly one owning symbol and calls its `main()`:

- `src/executable/index.ts` → `TtscBenchmarkPerformanceExecutable`.
- `src/executable/merge.ts` → `TtscBenchmarkPerformanceWebsiteMerger`.
- `src/executable/tsconfig-files.ts` → `TtscBenchmarkPerformanceTypeScriptFileSelector`.
- `src/executable/release.ts` → `TtscBenchmarkPerformanceRelease`.
- `src/executable/release-host.ts` → `TtscBenchmarkPerformanceReleaseHost`, the bundler or Metro process that `release.ts` starts.

Validate the package with `pnpm --dir benchmarks/performance run check` for strict types.

The first run packs the local `ttsc` workspace into tarballs, clones each fixture's three branches into `.work/`, installs the tarballs, runs `ttsc prepare`, then measures the matrix sequentially. Subsequent runs reuse the clones.

## Comparison with the last release

`release` measures time and memory. Every pull request runs two Linux x64 jobs in `.github/workflows/benchmark.yml`, one for `watch` and one for `launch`. Each job installs npm `0.41.2` and the packed PR head, and both versions take turns on its machine. It prints the comparison, uploads its samples and warns about each measure that became worse. The maintainer chose this division by workload in place of one job per version (#3056, #3598). Never compare a time with one from another job: two CPU models once reversed the verdicts on one tree.

```bash
pnpm run build --host                                      # what the checkout variant packs
pnpm --dir benchmarks/performance run release launch       # one lane
```

| Lane | Measures |
| --- | --- |
| `launch` | `ttsc --noEmit`, `ttsc` and `ttsx`, without a plugin and with `@ttsc/strip`: empty cache, nothing changed, one file edited |
| `lint` | `ttsc check` with the lint rules of the evidence template, and `ttsc format` |
| `watch` | `ttsc --watch --noEmit` with and without `@ttsc/lint`, from the first report through the edit sequence below, with peak and idle memory |
| `automovie` | `ttsc --watch --noEmit` in `packages/human` of a clone of [samchon/automovie](https://github.com/samchon/automovie), with typia, `@ttsc/lint` and `@ttsc/evidence`: first report, edits of the entry file and of a shared type, a type error and its repair, and the memory |
| `bundler` | A build and a watch session of Rollup, webpack and Rspack with `@ttsc/unplugin` |
| `metro` | `withTtsc`, the cache key, and one transform worker |
| `plugin-strip`, `plugin-lint` | The first build of a Go plugin, with no Go object to start from |

After timing each emitting launch, the harness checks the output for the expected edit and console call removal. The runtime entry must print one exact `RESULT {}` line. It does not import the edited file, so the line proves only that the entry ran. The launch log splits each observed peak into launcher and descendant memory in MiB.

The watch session first edits one file. It then writes ten different files at 250 ms intervals without waiting for a build between writes. The first write is at 0 ms and the tenth at 2250 ms. Next it writes 100 files, all source files once and all source files three times in succession, with no pauses within each group.

Each group runs first with valid edits, then with a distinct type error per file and revision. The final diagnostic report must contain exactly the final revisions together. The benchmark restores the files after each group and requires a clean build. It reports time from the first write, time after the last write and the clean rebuild separately. For the ten timed writes it also records the delay from each write to its first diagnostic. The settlement count tells the reader how many build markers to drain. The reported duration ends at the last marker and excludes the wait for the settlement message.

The report lists the CPU model that measured each version. In each burst total and clean rebuild, `writes` gives the median elapsed time from the start of the group through the last file write. It includes scheduled pauses and any contention with the watcher. The report keeps each turn's write span alongside its total. Verdicts still compare the full durations.

Each timing turn logs completed builds, marker arrival times and the final write time in milliseconds from the start of each group. A missing start appears as `?`. Markers arriving in one stdout chunk share a timestamp. Synchronous bursts delay stdout processing until the last write. A build reported then may have begun or finished earlier.

Each version clears its private Go objects and plugin cache before its one lint preparation, which runs between the two watch workloads. The log shows elapsed milliseconds for that preparation and each synchronous `go build` call. The call bounds include process startup and waiting. Other work includes Go metadata queries and trace collection. Module downloads can be cached. This single observation has no verdict. The published version prepares first, so the other can find the files of the Go SDK in the system's page cache. Use `plugin-lint` for repeated measurements without tracing.

Watch memory logs split the five-second and one-minute readings after edits by process in MiB. These details do not affect verdicts.

An idle table without the original launcher's memory contributes no watch sample. If the watch exits before the harness asks it to stop, the comparison fails.

For each memory turn, `editPeaks` records the edit group active when the observed process tree first reached its maximum during edits. The launcher and descendant readings come from that same sample. The group includes the pause after the edit. Memory held from earlier work can contribute to the peak.

During Linux watch memory turns, a worker reads the process table independently of the writer. It waits 20 ms between reads. Each sample belongs to the edit group active when collection began, even when the harness receives it after a burst. Older runs could miss all samples during synchronous writes. Short spikes between readings can still go unseen. Timing turns run without the sampler.

Each descendant at the peak also shows its memory in the last sample before edits if its process ID and start time match. These rows reuse the two existing samples. Linux supplies a short command name that may be truncated. Other systems show `unknown`. The report omits process IDs and arguments. Shared pages count once per process.

- The project is a copy of `packages/ttsc/src`, except in `automovie`. There, each variant has a clone of one fixed commit, and both have the same `typescript` and `typia`. Each variant has its own installation, temporary directory and Go caches below one temporary root, which is deleted at the end.
- On macOS, `automovie` needs a higher limit of open files than the system's default. The published 0.41.2 keeps every watched file open, about 10,000 here, so it reaches the default one, reports `EMFILE` and then misses an edit.
- On macOS, both variants must load the optional `fsevents` package, and the run stops without it. `ttsc --watch` would otherwise fall back to `fs.watch`, which hears an edit earlier and costs other memory. The installation runs no install script, because npm drops the package over one that its tarball does not have.
- `TTSC_BENCH_RELEASE` names the published version, `latest` by default. `TTSC_BENCH_RUNS` replaces a lane's number of turns.
- Both versions run on one machine in the order A B B A. For `launch` and `watch`, the further argument `release` or `candidate` measures just that version. Both modes discard the first timing turn.
- Memory is the resident memory of the process and everything it started. It comes from turns of its own, because reading it takes processor time: as many as for the time in `launch` and `lint`, one in `plugin-strip` and `plugin-lint`, and three in the other lanes. Two equal variants with three samples each lie fully apart in one comparison of ten, so repeat such a row before you explain it. Windows answers more slowly than Linux, so a short peak can be missed there. A command that ends before its first reading adds no sample.
- On macOS, the memory is the physical footprint instead. There the resident memory counts pages that a process has already returned: a resting compiler host had 206 to 220 MiB of it and a footprint of 137 to 144. The run compiles a small reader for it with `cc`, which the command line tools of Xcode bring.
- A bundler or Metro that has nothing to do is measured in two parts. Its JavaScript counts by what the heaps and buffers of all threads still hold after a forced collection, because the resident memory of an idle Node process depends on when it last collected. In one version that moved from 698 to 1242 MiB. The native processes count by their resident memory.
- A measure is `worse` or `better` when the middle halves of both sample lists lie apart. `release compare` joins two Linux x64 reports of one version each from `.work/results/benchmark-release` and `.work/results/benchmark-candidate`. There a time that two CPU models measured is marked `(other CPU)` and raises no warning.

## The matrix

A **cell** is one `(project, branch, tool, op, threading)` measurement.

- **Branches** (each fixture is a forked repo with all three):
  - `legacy`: stock `tsc` / `eslint` / `prettier`
  - `ttsc`: `ttsc` over the native TypeScript 7 `typescript` runtime
  - `ttsc-lint`: `ttsc` with `@ttsc/lint` folded into the compile pass
- **Ops**: `build` (emit), `noEmit` (type-check only), `eslint` (legacy only), `format` (legacy `prettier --check` vs `ttsc format`).
- **Threading**: compiler and lint cells use `single` (`--singleThreaded`) plus `checkers2` / `checkers4` / `checkers8` (`--checkers N`). Legacy cells and `eslint` cells are `multi` only. Format keeps `single` plus the bare default `multi` row because `--checkers N` does not control formatter work.
- **Tool resolution** (set per cell, recorded in the report):
  - legacy: `tsc`, `eslint`, or `prettier` depending on op
  - ttsc: `ttsc`; raw TypeScript-Go is also measured as a parallel `tsgo` cell on the same clone so the ttsc launcher overhead is observable
  - ttsc-lint: `ttsc+@ttsc/lint` for build/noEmit, `ttsc-format` for format

Cell IDs follow `project:branch:op:threading`, with `:tsgo:` inserted before the op for raw TypeScript-Go cells (e.g. `vue:ttsc:tsgo:build:single`). Run `--list` to print the resolved grid for the selected fixtures.

## Fixtures

| Project | Repo | Kind | Package mgr |
| --- | --- | --- | --- |
| `vue` | `samchon/ttsc-benchmark-vue` | frontend monorepo | pnpm |
| `rxjs` | `samchon/ttsc-benchmark-rxjs` | library monorepo (cjs / esm / types per package) | yarn |
| `typeorm` | `samchon/ttsc-benchmark-typeorm` | ORM library | pnpm |
| `zod` | `samchon/ttsc-benchmark-zod` | schema library monorepo | pnpm |
| `nestjs` | `samchon/ttsc-benchmark-nestjs` | backend framework monorepo (9 packages per op) | npm |
| `vscode` | `samchon/ttsc-benchmark-vscode` | application monorepo | npm |
| `shopping-backend` | `samchon/shopping-backend` | plugin-heavy service (typia/nestia source plugins) | pnpm |

Per-project commands, install/prepare overrides, and prerequisites live in `src/TtscBenchmarkPerformanceConfiguration.ts`. The export-free `src/executable/index.ts` only invokes `TtscBenchmarkPerformanceExecutable`; every reusable behavior lives in an equal-named class or namespace under `src/`.

## CLI flags

| Flag | Effect |
| --- | --- |
| `--project NAME` / `--project=A,B` | Limit to named fixtures. Stacks; positional names work too. |
| `--cell-filter REGEX` | Keep cells whose ID matches. Stacks. |
| `--ttsc-build-only`, `--only-ttsc-build` | `ttsc` branch, `build` op, non-`tsgo` cells only. |
| `--lint-only` | Only the lint comparison set (`legacy:noEmit`, `legacy:eslint`, `ttsc:noEmit`, `ttsc-lint:noEmit`). |
| `--format-only` | Only `format` cells. |
| `--setup-only` | Pack + clone + install + `ttsc prepare`. No measurement. |
| `--verify-only` | Run each selected cell once and fail loudly on any error. |
| `--sequential` | Clone, measure, and delete one `(project, branch)` at a time instead of holding all clones in `.work/` simultaneously. Disk-cheap mode for GitHub Actions and other space-constrained CI. Mutually exclusive with `--setup-only` / `--no-setup`. Env: `TTSC_BENCH_SEQUENTIAL=1`. |
| `--pack-only` | Build and pack the local ttsc / @ttsc/lint / platform tarballs into `TTSC_BENCH_TGZ` and exit. No clones, no measurements. Used by the CI `pack` job to seed a shared artifact that the matrix `measure` jobs consume with `--no-pack`. |
| `--no-setup` | Skip pack/clone/install; measure the existing clones. |
| `--no-install` | Skip the install step inside setup. |
| `--no-pack` | Reuse tarballs already in `TTSC_BENCH_TGZ` (same as `TTSC_BENCH_SKIP_PACK=1`). |
| `--force-install` | Reinstall even when `node_modules` is already present. |
| `--allow-missing` | Tolerate fixtures whose clones failed setup instead of aborting. |
| `--reset` | Discard the previous report; do not merge with prior measurements. |
| `--no-website` | Do not publish into `website/public/benchmark/performance.json`. |
| `--verbose` | Tee child stdio (install / pack / build) live and add `[cmd]` / `[step]` / `[timer] start` traces. Default output is milestone-only; use this when an AI/agent run needs the full transcript for diagnosis. |
| `--list` | Print the per-fixture cell grid and exit. |

## Environment overrides

A relative path resolves against the working directory of the command. `pnpm --dir` makes that the package folder.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TTSC_BENCH_WORK` | `benchmarks/performance/.work` | Working directory for this run: clones, report, and checkpoint. `<WORK>` below is its resolved value. Each benchmark package resolves its own root, so this package never writes into a sibling's. |
| `TTSC_BENCH_TGZ` | `<tmpdir>/ttsc-tgz-<pid>` (`<tmpdir>/ttsc-tgz` with `--no-pack`) | Tarball staging directory. |
| `TTSC_BENCH_OUT` | `<WORK>/report.md` | Markdown report destination. The JSON report is written beside it, with `.json` in place of `.md`. |
| `TTSC_BENCH_CHECKPOINT` | `<WORK>/benchmark.checkpoint.json` | Intermediate snapshot rewritten after each cell so an interrupted run is resumable. |
| `TTSC_BENCH_RUNS` | `5` | Measured runs per cell. |
| `TTSC_BENCH_WARMUP` | `1` | Warmup runs per cell (excluded from reported samples). |
| `TTSC_BENCH_RETRIES` | `2` | Retries allowed for a `race`-classified failure. |
| `TTSC_BENCH_SEQUENTIAL` | - | `1` enables the disk-cheap sequential mode (same as `--sequential`). |
| `TTSC_BENCH_SKIP_PACK` | - | `1` reuses tarballs in `TTSC_BENCH_TGZ` (same as `--no-pack`). |
| `TTSC_BENCH_REQUIRE_QUIET` | - | `1` turns the host-load warning into a hard error. |
| `TTSC_BENCH_SKIP_LOAD_CHECK` | - | `1` disables the host-load check entirely. |

## Method

- Each cell runs `WARMUP` unmeasured passes (absorbs cold filesystem cache and Go runtime warmup) then `RUNS` measured passes. Reports and the dashboard derive the **minimum** from the full raw sample list retained in JSON.
- `ttsc-lint` build/check cells add `--diagnostics` and parse `@ttsc/lint time`, `ttsc check plugin @ttsc/lint time`, and any `ttsc transform host [...] time` lines from stdout. The dashboard uses the native `@ttsc/lint` timing as the green lint segment; the sidecar total is retained for audit because it also includes TypeScript-Go Program and diagnostics work that belongs in the compiler segment.
- Plugin binaries are built by `ttsc prepare` during setup, never during a measured run, so compiler timings do not include plugin build time.
- Non-zero exits are classified from captured output. A `race` (TypeScript-Go data-race markers, `concurrent map`, `fatal error`, `panic:`, `DATA RACE`) is retried up to `RETRIES` times and the clean timing kept; a deterministic `error` is recorded as failed without retry.
- Cells are measured **sequentially** so they do not compete for CPU.
- `--sequential` is a separate, disk-cheap top-level mode: instead of cloning all fixtures up front, it clones one `(project, branch)`, measures its cells, deletes the clone, and moves to the next. The tarball pack runs once at the start. Per-project metadata (file count, legacy `typescript` version, host spec) is captured while each clone exists and reused for the final report. The published `website/public/benchmark/performance.json` is merged in place after every cycle, so an interrupted sequential run leaves a resumable snapshot just like batch mode. Verify-only runs skip the per-cycle website write to avoid noisy host-metadata-only commits.
- Publication sweeps run on an external quiet host, not in the repository's GitHub Actions workflows. `pnpm --dir benchmarks/performance run merge -- <partials-dir> <website-benchmark.json>` can still fold partial `report.json` files into `website/public/benchmark/performance.json` by id: cells without a newer measurement stay, and a newer cell replaces the older one by its `measuredAt`. Partial reports also hold the cells they started from, which change nothing. The latest report that contributed a cell sets the top-level `date` / `host` block.
- At startup the runner checks `loadavg[0] / cpus()` and warns when the ratio exceeds 0.5, the fastest cells (`ttsc:build:single`, ~2 to 8 s) drift 20 to 60 % on a busy host. Override with `TTSC_BENCH_REQUIRE_QUIET=1` to error instead, or `TTSC_BENCH_SKIP_LOAD_CHECK=1` to silence.

## Output

| File | Contents |
| --- | --- |
| `<WORK>/report.md` | Per-project Markdown table (`Branch \| Op \| Threading \| Min \| lint timings \| Samples \| Failure`) preceded by a `Host` block (OS, kernel, CPU, RAM, `node` / `ttsc` / `typescript` / `tsgo` versions). |
| `<WORK>/report.json` | Same content plus per-sample timings, retry counts, exit statuses, and the time each cell was measured. |
| `<WORK>/benchmark.checkpoint.json` | Same shape as `report.json`, rewritten after every cell so a Ctrl-C run leaves a resumable snapshot. |
| `website/public/benchmark/performance.json` | Dashboard view consumed by https://ttsc.dev/benchmark. Merged in place, cells not re-measured in this run keep their previous values. Skip with `--no-website`, wipe and replace with `--reset`. |

`.work/` is git-ignored; results are an ephemeral artifact and never committed.

Whenever a benchmark table is reported or published, mirror it to the active PR. Use one sticky comment headed by `<!-- ttsc-benchmark-results -->`; update that comment in place for each newer run instead of adding another comment. Include the table, report paths, and any invalid or missing cells. If the branch has no PR yet, keep the table in the local report and post the sticky comment as soon as the PR exists.
