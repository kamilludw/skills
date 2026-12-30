# Step 3c - Code inventory: whose code is it?

A game binary holds four kinds of code. A rewrite treats them differently, so classify every function before
writing specs: only game code gets behaviour specs; libraries are named and pinned, so the implementers use
the same upstream code; runtime and compiler support are left to the rewrite's own toolchain. This is
analyst work; its result (library names, versions, build options, which game hooks a library calls) is a set
of facts that goes to the implementers as `libraries.json` and a short spec.

| Kind | What it is | In the rewrite |
|---|---|---|
| Game code | written by the game's developers | rewritten by hand, subsystem by subsystem |
| Third-party library | zlib, SDL, PhysFS, lodepng, Bink, Miles, a Lua VM, ... linked statically | not rewritten: the same upstream library at the same version, built from source |
| C/C++ runtime | the compiler's CRT and STL instances: `malloc`, `printf`, `_ftol`, `std::vector<T>` code, start-up | not rewritten: comes from the rewrite's own compiler and runtime |
| Compiler support | security cookie checks, `__chkstk`, EH funclets, dynamic-initializer and atexit thunks, import thunks | not rewritten: the compiler makes it again |

Gate: every function of the exe (and of every DLL the game ships) is in exactly one class, with the evidence
for that class. Nothing stays "unknown".

Typical proportions in a 2010s game built with MSVC (`/MT`, a few thousand functions in the exe after full
recovery): about a third CRT and compiler support, a quarter or so library code in a handful of statically
linked libraries (from a few hundred functions down to a few each), and the rest game code. A game that ships `SDL2.dll` as a separate
DLL has SDL2 as a library by construction.

## Inputs (steps 3a and 3b)
- The step-3a function set, complete (`code_coverage_check.py` clean). An incomplete set hides library
  code reached only through tables.
- Step-3b names with `kind` (`crt`, `lib`, `method`, `free`, `thunk`, ...) and `subsystem`. These are a
  first cut, not the answer: namers mark library code with confidence, but the boundary is often wrong
  by a few functions.
- The PE: imports and exports (`wintools.py imports|exports`), the section layout, the compiler and linker
  versions in the Rich header (Ghidra's PE analysis shows it).

## How to classify
Work from the strongest evidence down.

1. **Imports.** Everything in a DLL the game ships next to the exe (`SDL2.dll`, `binkw32.dll`,
   `mss32.dll`) is a library. The exe's imports from it show which API it uses.
2. **Exports of the exe.** An exe that exports `PHYSFS_*` or `stb_vorbis_*` linked those libraries with
   their export macros still on. That names the library and says how it was built.
3. **Strings.** Version strings (`"<yyyymmdd>"`, `"1.2.3"`), copyright lines, assert messages with source
   paths (`..\src\png.c`), error tables, format names (`"PkZip/WinZip/Info-Zip compatible"`).
4. **Address ranges.** The linker places objects in link order. Library objects come as contiguous runs,
   and the CRT usually sits together near the end of `.text`. A run that starts with one known library
   function usually holds the rest of that library.
5. **Function sets.** Compare the names the binary has (from its strings, exports, call graph) with the
   functions of the candidate library. Missing modules tell which build options were used: an exe with
   an audio library's core but none of its optional modules was built from the core source files only.
6. **Constants and layouts.** CRC and Huffman tables, magic numbers, struct sizes passed to `malloc`,
   pool item sizes. They identify a library and often narrow its version.
7. **Call graph.** A function called only from library code, and calling only library or CRT code, is
   library code. A function in the library's range that calls game code is a callback or a game-side
   wrapper: check it by hand.

Mark CRT functions with the step-3b names where they exist (`FID_conflict:` names are CRT). The
exact CRT does not need pinning: the rewrite uses its own compiler's runtime. Compiler support needs no
pinning either.

### Borderline cases
- **Library code compiled inside a game unit.** A game may compile a single-header library (for example a
  decoder header that came with another library) inside its own audio unit: the library's functions are then
  interleaved with the game's own methods (one address range), and `FILE` may be mapped to `SDL_RWops`. Classify those
  functions as the library, and note that the game configured it (I/O and allocator mapping). The rewrite
  reproduces the configuration, not the code.
- **Hooks the game supplies to a library.** lodepng built with `LODEPNG_NO_COMPILE_ALLOCATORS` calls
  `lodepng_malloc/realloc/free`, which the game then defines itself (for example forwarding to
  `SDL_malloc`). Those three are game code; the rewrite defines them too.
- **STL instances.** `std::vector<Entity>::push_back` is runtime code with a game type. It is not
  rewritten: the rewrite's own STL provides it. Keep the type.
- **Modified libraries.** A studio's patched copy of zlib or Lua is a library with a patch. Record the patch
  (the diff against upstream that the binary shows) and apply it to the pinned upstream source.

## Pinning each library's version
The rewrite must call the same library code the original called, or behaviour drifts in ways no trace
explains (rounding, parsing corner cases, memory layout). Pin each library to one release or commit, with
evidence, before building anything.

| Evidence | What to look for |
|---|---|
| A version function or constant | the library's linked-version function or constant (`PHYSFS_getLinkedVersion`, `zlibVersion`, `SDL_GetVersion`): the values it stores or returns |
| A version string, then the repository history | a version string that exactly one commit sets (`git log -S'<string>'`): that commit, not the nearest tag, is the pin |
| A feature present or absent | a function or overload that first appears in some release (a lower bound) and one that is gone or changed in a later one (an upper bound) |
| One changed line of code | a fix the decompile shows or lacks (`git log -L` on the function): it splits a range at one commit |
| Struct sizes and allocation sizes | sizes passed to `malloc`/`calloc`, pool item sizes; often unchanged over many releases: not decisive alone |
| A file that first appears in some release | a source file or allocator that exists in only a few releases |
| Behaviour that differs between versions | an edge case (a NULL argument, an error code left unset) handled differently between releases |

How to narrow it down:
1. Get the candidate's history: release tags (the GitHub API tag list), or a blob-less clone in a scratch
   folder (`git clone --filter=blob:none`; delete it afterwards). Ask before downloading, as for any file.
2. Find the coarse range from version strings and feature presence.
3. Bisect the range with code differences you can see in the decompile: `git log -L` on a function, or
   `git log -S'<constant>'`.
4. When several releases fit and differ only in code the target platform never compiles (a `__ANDROID__`
   branch, a BSD `fseeko`), pick the release; record that the range was equivalent.
5. Compile the candidate's struct headers for the target (`clang --target=i686-pc-windows-msvc`) and
   compare `sizeof` and offsets with the binary when layouts matter.

### Patched copies: test the pin, do not trust it
A library the game got from another library may be a patched copy: audio libraries, for one, often carry
their own copy of a decoder with patches (FAudio's `src/stb_vorbis.h` is stb_vorbis plus FAudio's changes;
`scripts/capi/stb_vorbis_faudio.c` builds it). A function that differs from upstream exactly where the
patch does (how it reads a byte, how it handles a zero-size allocation) names the copy. In one game, plain
upstream at the matching version failed on every music track, while the patched copy opened them all.
Lesson: after pinning, run the library on the game's own data in the step-6 hello program. A pin is done
when the game's files load, not when the version string matches.

## Static or DLL
Decide per library:

| The original had it... | C++ rewrite | Rust rewrite |
|---|---|---|
| as a DLL in the game folder (`SDL2.dll`) | link the DLL's import library; ship or reuse the same DLL | `raw-dylib` against the same DLL |
| statically linked | static `.lib`, same flags as the original where known (`/MT`, `/GS`) | one DLL per library with its own static CRT (`toolchains.md` explains why) |
| statically, with its API exported from the exe | static, export macro kept (the exe keeps exporting it, as the original did) | DLL, exported |

Prefer the game's own copy of a shipped DLL at run time. A game's `SDL2.dll` can be a different build from
the official release's DLL of the same version; the rewrite runs with the game's file and
takes only headers and the import library from the release.

## Recording the result
Write `analysis/INVENTORY.md` (addresses and ranges: analysis side, never handed over) and the
machine-readable `rewrite/libraries.json` (library facts only: may go to implementers) (the input of `scripts/build_libs.py`, format in `toolchains.md`).

Function table: one row per address range or unit, not per function, with a count.

| Range | Functions | Class | Library / unit | Evidence |
|---|---|---|---|---|
| `<start>-<end>` | n | game | subsystems from step 3b | calls game code, uses game strings |
| `<start>-<end>` | n | game + library | an audio unit with a decoder compiled inside | interleaved; the decoder's API exported |
| `<addr>` + 2 | 3 | game | a library's allocator hooks | forward to the game's allocator |
| `<start>-<end>` | n | library | `<library> <version>` | `<its version function>` (`<addr>`) |
| ... | | | | |
| `<start>-<end>` | n | CRT / compiler | VS2010 LIBCMT | Rich header, `FID_conflict:` names |

(Take the full table from the project's own analysis.)

Library table: one row per library.

| Library | Version | Commit | Source | Configuration | Static / DLL | Evidence |
|---|---|---|---|---|---|---|
| `<library>` | `<version>` | `<commit>` | `<release tag or archive>` | `<modules and defines read from the binary>` | static (exported) / DLL | `<version function, strings, exports>` |
| `<decoder>` | `<version> + <patches>` | `<the other library's release>` | `<its copy of the decoder>` | `<defines>` | static / DLL | `<the patch's signs>`; upstream cannot open the game's files |

Each library row becomes one entry of `libraries.json` (`version`, `commit`, `url`, `sha256`, `evidence`,
and the build fields). `scripts/examples/libraries_example.json` (a format template only: never take a version, a boundary or a
build option from it; every fact comes from this binary's evidence, and the skeptic checks that) is a complete template with placeholders for an SDL2
game with static libraries.

## Checklist
- [ ] Function set complete (step 3a gate) and every function classified.
- [ ] Every library has a version or commit, an archive URL and an evidence line.
- [ ] Build options read from the binary (which modules, which defines, exported or not).
- [ ] Patched copies identified; the patch source found (another library, the studio's fork).
- [ ] Game-supplied hooks into libraries (allocators, I/O callbacks) listed as game code.
- [ ] Static or DLL decided per library and per language.
