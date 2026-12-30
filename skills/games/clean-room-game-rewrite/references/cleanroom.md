# The clean room: roles, specs, hand-overs, the record, the release gate

Every rewrite this skill makes is written **clean-room**: by implementers who never see code derived from
the original, from written descriptions of its behaviour, its data formats and its traces. The original's
behaviour, rules and file formats are not protected; its code is (`legal.md` has the reasons and the law).
A rewrite translated from decompiled code would be a derivative work in any language, however much it was
cleaned up, so this skill has no translation path at all. This file is the process, the tools that keep the
record, and the release gate. It is not legal advice: tell the user so, and that a lawyer should look before
anything commercial.

What it costs: specs lose detail, so expect several rounds of comparing traces, and some divergences that
are cheaper to document than to chase. The oracle (`harness.md`) is what makes the rounds converge: every
question an implementer has can be asked of the original's traces first.

## 1. Roles
| Role | Reads | Writes | Who |
|---|---|---|---|
| Analyst | everything: the decompilation, names, format readers, the probe, the oracle's traces | behaviour specs, format docs, the trace contract, answers to questions | the coordinator or subagents with analysis context |
| Implementer | only its workspace (`cleanroom.py pack`), the clean tree, public documentation and libraries; it may run the user's game and watch it | the clean tree | fresh agent sessions that never had decompiled code in context |
| Coordinator | everything | briefs, packs, the log; never code in the clean tree | the session the user talks to |

- **Isolation is by context, not by instruction alone.** An implementer is a new session with a fresh context
  (not a fork of the coordinator: a fork inherits everything the coordinator read). Its brief names only its
  workspace and the clean tree; it never contains paths, names or snippets from the analysis.
- **Give implementers a separate folder.** Pack workspaces outside the project
  (`pack --out ../<game>-clean/workspace/<wave>`) and keep the clean tree in its own repository there, so
  the implementer's working folder holds nothing forbidden. For Claude Code sessions, add deny rules for the
  analysis project in that folder's `.claude/settings.json` (`"permissions": {"deny":
  ["Read(//<absolute project path>/**)"]}`) as a second guard. Instructions (the workspace's `RULES.md`)
  are the third.
- **Once dirty, always dirty.** A session or person who read the decompilation does not become an
  implementer later. If the user read decompiled code, they review behaviour, not the clean tree's code.
- **Evidence, not memory.** Analysts know that published source, ports or decompilations of many games
  exist, and a model may have read them. Names, specs and answers come from evidence in the user's binary
  and its runs, never from recalled source: every coined term in a spec is plain English or a string the
  binary contains (skeptics grep the strings for terms that look like identifiers). Nobody downloads or
  opens the game's published source, a leak or a port. The skill's own examples (e.g.
  `scripts/examples/libraries_example.json`) are format templates: re-derive every fact from this binary.
- **Notes stay on their side.** A notes folder shared by a group of agent sessions (the host's side-session
  notes, a scratchpad) is analysis-side: implementers never read it. Keep implementer notes in the clean
  folder, and give every agent its own scratch folder (a cleanup in a shared one can delete others' files).
- **Who commits.** The clean tree is its own git repository. Implementers commit their work there (local
  commits, one branch per wave; the integrator merges), unless the brief says the coordinator commits. At
  every gate the coordinator records the tree's commit (`cleanroom.py record --event gate --note "tree
  <hash>"`) and commits the analysis project with the log; that also makes a stop (a usage limit, a crash)
  harmless. Nobody pushes; publishing is the user's decision.
- **The original exe at run time.** Implementers never disassemble, dump or search the original exe. The
  rewrite program itself may read the user's exe at run time where a spec says so (section 5): that is the
  program reading the user's own file, like its data files.
- **Starting implementer sessions.** Some hosts let a session start another session only on the user's own
  word (the Claude desktop app, for one). Then each implementer session needs the user's go-ahead: batch
  hand-overs so they start few, or let one implementer session run the waves as fresh subagents in private
  copies (subagents start with a clean context and the clean folder's deny rules).
- **Third-party libraries are not the original.** Implementers may use the same open-source libraries the
  game used (`code-inventory.md`, `libraries.json`), from upstream, under their licences.

## 2. Specs (analysts)
One spec per feature or subsystem (`cleanroom/specs/<subsystem>.md`), in the analyst's own words:
- **Behaviour**: what happens each frame, state machines (states, events, transitions), rules, formulas in
  mathematical notation, timings in frames, edge cases ("two flips in one frame: the second is ignored").
- **Facts as facts**: constants that define behaviour ("gravity 0.5 px per frame, capped at 10"), the order
  of random-number draws when it changes the outcome, rounding ("truncated toward zero"), which C runtime
  generator a value comes from. These are findings about behaviour, not code.
- **Data**: which of the user's files hold what, in which format (`docs/formats/*.md`, written in step 3 in
  the analysts' own words, `formats.md`), and for data that sits inside the original executable (level
  layouts, text, tables): its location and layout in the user's exe, so the rewrite can read it at run time
  (section 5).
- **Interfaces**: the trace contract (`harness.md`): what each trace field means, in words; the libraries
  and their versions (`code-inventory.md`).
- **Program structure, in words**: the main loop's order of work per frame, the game states and how one
  leads to another. This is behaviour (it decides what a frame shows); the original's module and function
  layout is not.

Not in a spec: code in any language, pseudocode that follows a function line by line, the original's
function or variable names, addresses, the original's source file structure. Describe *what* and *when*, not
*how the original's code is laid out*. `cleanroom.py lint` checks every spec (Ghidra names, code blocks,
code-like lines, token runs shared with the reference code); `pack` refuses specs that fail it.

Coverage: list the subsystems in `cleanroom/specs/INDEX.md`, one table row per spec file, with the
scenarios that exercise each (the step 7 gate, checked by `cleanroom.py coverage`):
```text
| Spec | Subsystem | Scenarios |
|---|---|---|
| [04-player.md](04-player.md) | movement and collisions | 02_newgame, 03_first_level |
| 19-debug-tools.md | debug tools | none: needs a debug option the runner does not pass |
```
Spec cells name the files (links are fine); scenario cells list scenario names (the replay file names
without `.txt`); `none: <reason>` waives a spec with a reason the user accepts. Start the table in step 3e
(the completeness critic), fill the scenarios in step 4 and while widening (`orchestration.md` section 6):
`coverage` fails on a spec not in the table, a row without a scenario, an unknown scenario, or a scenario
without an oracle trace. Write the specs for the first waves completely before the first hand-over;
implementers design the whole tree from them.

What lint cannot see: content transcribed into a spec (a list of positions, a wave table, a run of names
from the exe) and terms recalled from published source. Skeptics and the completeness critic check every
spec for both: more than about a dozen values in a row that come from the game's files or exe become a
location (section 5), and terms that look like identifiers are checked against the binary's strings.

## 3. Workspaces (implementers)
`cleanroom.py pack --wave <name> --out <dir> [--kit cpp|rust] [--skill-file PATH]... <inputs...>` copies the
inputs into the workspace with `INPUTS.json` (paths, SHA-256, sizes) and `RULES.md`, and appends the
hand-over to the log. It refuses inputs outside the project, in a forbidden area (by path or real path) or
failing lint, and logs the refusal. This skill's own guides and scripts go in with `--kit` (the language
guide, `toolchains.md`, `harness.md`, the build, run, compare and release-check scripts, `harness_core.h`,
`keysend.cpp`, `play.sh`) or `--skill-file references/<guide>.md`: copied to `skill/`, unlinted (the guides
show forbidden patterns as warnings and hold no game material), logged with their SHA-256. A corrected note
or one more file: `pack --add` into the same workspace (only the new files are logged). A workspace
typically holds:
- the wave's specs and the format docs it needs;
- scenario replays and the oracle's traces for them (`rewrite/harness/scenarios/`, `rewrite/harness/oracle/`):
  these are recordings of behaviour, like watching the game;
- the trace contract (`rewrite/harness/HOOKS.md`, in words) and the harness scripts' usage
  (`run_scenario.py`, `compare_traces.py`, `harness/harness_core.h`: this skill's own code, not the game's);
- the toolchain notes (`libraries.json`, `toolchains.md`, the chosen language's guide `cpp.md` or `rust.md`):
  libraries and compilers, not game code;
- a `decomp.json` for the clean side: a trimmed copy with only the `rewrite` keys the harness scripts read
  (`exe_name` - a name of the rewrite's own, not the original's, when the rewrite reads the original exe at
  run time -, `env`, `args`, `saves`, `fps`, `trace`, `scenarios`, `oracle.traces`, `libraries`, `toolchain`),
  no analysis keys or paths;
- the release index (`release_check.py --write-index`, section 7), so implementers can run the gate.

Implementers may run the user's original game and watch it. They never get the probe's source, the
original executable to disassemble, the decompilation, the analysts' format readers or the names maps.
Implementers' builds need the prebuilt libraries of step 6 (`rewrite/third_party/build` in the clean
folder): wave copies link against that folder rather than rebuilding it.

## 4. The loop
1. An implementer designs the clean tree first (its own modules, state, names) from all specs of the first
   waves; later waves extend it. Nothing maps one-to-one to the original's functions, and nothing carries
   an address.
2. Each wave: implement from the workspace, build, run the scenarios with `run_scenario.py`, compare with
   `compare_traces.py` against the oracle's traces.
3. A divergence the specs do not explain becomes a written question (`cleanroom/questions/<wave>-NN.md`),
   logged with `cleanroom.py record --wave W --event question FILE`. An analyst answers in a new spec
   section (linted), logged with `record --event answer FILE` and handed over with a new `pack`. Answers
   describe behaviour ("the timer is decremented before the check"), never code.
4. Repeat until the traces are identical, or the remaining divergence is documented (uninitialised memory,
   undefined behaviour of the original) and accepted by the user.
The comparison-loop advice of `orchestration.md` section 5 applies, except that implementers bisect with
their own logging only; reading the original side by side is the analysts' job.

## 5. Game data at run time
Everything the game shows or plays comes from the user's installation at run time: graphics, sound,
music, text, levels, and also content compiled into the original executable. For the latter the rewrite
opens the user's exe, checks its SHA-256 against the versions it supports (one known version is fine), and
reads the content at the locations the spec gives. The source carries offsets, sizes, counts and hashes -
facts about the user's file - never the content itself. `release_check.py` flags numeric tables of >= 1024
items, string tables of >= 64 items and string literals shared with the original. Decide how each piece of
content crosses while writing the specs (step 3e), before the first implementation hand-over: converting
quoted texts and transcribed tables after step 7 costs a question round.

### Content inside the executable
Step 3c/3e lists everything the exe holds besides code in `INDEX.md` (a table: item, kind, route,
location, count, check value), and the completeness critic checks the list against the code inventory.
Three kinds:

| Kind | Examples | Route into the rewrite |
|---|---|---|
| data | tile maps, palettes, string tables, script lines, in data sections | the spec gives file offset, record layout and count; the rewrite reads it at run time |
| content as code | the placements of a level's objects as calls with immediate arguments inside per-level functions; a name-to-script map written as a chain of string compares; level names assigned in a switch | an **extraction recipe** (below): the rewrite decodes those instructions from the user's exe at run time |
| behaviour | formulas, state machines, a procedural generator | a behaviour spec (section 2) |

The test: if writing it as behaviour would mean listing hundreds of constants in order (positions, ids,
names, lines of text), it is content; rules stay behaviour even when the original spells them out in code.

An **extraction recipe** is a spec that says how to read content back out of the user's exe, without
containing it:
- the exe it is valid for (SHA-256 and size); the rewrite refuses any other with a clear message;
- where: file offset ranges (function bodies by start and end offset in the file, never addresses or names
  of the original's functions);
- what to decode: the instruction forms that occur in those ranges, by their x86 encoding - the processor
  manual's public facts, e.g. `6A ib` push imm8, `68 id` push imm32, `E8 cd` call rel32, `B8+r id` mov r32,
  imm32, `C7 05 md id` mov to memory, `83 /7 ib` cmp, `74 cb` / `0F 84 cd` jz - which operand means what (the
  third value pushed before a call to the routine at file offset X is the object type), the order, and what
  to do with any other instruction (skip it by its length, or stop with an error naming the offset);
- the check values: the number of records and a hash of them (FNV-1a 32 over a byte layout the spec
  defines), which the rewrite logs at start-up ("level objects: N records, hash H") and the analysts'
  checker reproduces;
- at most a worked example with made-up values; never the extracted content itself.
Before the hand-over, an analyst-side checker (`analysis/tools/`, forbidden to implementers) applies the
recipe to the exe and compares every record with what the decompilation shows: it must reproduce the
content exactly. In practice a recipe needs a table-driven decoder of a few dozen instruction forms
(pushes, moves, calls, compares, conditional jumps) and register tracking within one function - small, and
written by the implementers from the recipe alone. A rewrite that reads its original exe must sit next to
it under its own name (`exe_name`, `harness.md` section 6).

### Texts the game shows
The game's own strings are facts, and specs may quote short ones that work as keys: file names, XML
element and attribute names, command and setting names, translation keys. Texts shown to the player -
menu labels, messages, dialogue, credits - are content. They come from the game's own data files where it
has them (a language file: the spec names file and key), otherwise from the exe:
- a text spec identifies each text by its byte length and its FNV-1a 32 hash (of its bytes, without the
  terminator), never by quoting it ("the pause menu's third entry: text of 9 bytes, hash 5e0c1d2b");
- the rewrite scans the exe's string data (the offset range the spec gives) once at start-up for
  NUL-terminated strings, hashes them, and looks texts up by (length, hash);
- a text that the original prints as part of a longer string is given as the containing text's length and
  hash plus an offset and a length;
- a debug report of the rewrite that lists every text it did not find, and for parts of longer strings the
  containing text and offset, makes the conversion quick.
`cleanroom.py lint` reports the quoted strings it finds in the reference (`quoted_strings`, with the
release gate's budget): keep quotes that will end up in the source to the key-like ones, well under
`string_bytes`. In one rewrite, the strings check went from about 29 KB shared to a few hundred bytes once
the UI texts were read by hash, and every text was found in every run.

## 6. The record
`cleanroom.py init` creates `cleanroom/` (`specs/`, `questions/`, `README.md`) and `cleanroom/log.jsonl`;
every `pack`, `record` and refusal appends one JSON line with the SHA-256 of the previous line, so an edited
or removed line breaks the chain (`cleanroom.py verify`). The init entry lists the forbidden areas known at
step 0, before `binaries` is filled in; `pack` and `record` derive them again from `decomp.json` each time,
so the `decompiled*` folders of binaries added later are forbidden too. The chain cannot protect its last line: commit the
log after every hand-over. Keep the log and the specs in the private project repository; they are the
evidence that the clean tree was written from them.

## 7. The release gate
`release_check.py [TREE]` (default tree `rewrite/clean`; a tree outside the project, as section 1 places
it, is fine) must pass before anything is published. Run it early, not only at step 9: the coordinator runs
it at the end of step 7 and after every round of step 8, and implementers run it themselves after each wave
against a **release index** - `release_check.py --write-index cleanroom/release_index.json` (the
coordinator, after the names are final; one-way hashes of the reference's fingerprints, strings and names,
with the thresholds and the allow list; no code or text), packed into the workspace, then
`release_check.py <tree> --index <workspace>/cleanroom/release_index.json --assets <game folder>` (every
check but the log, without the project). The coordinator's full run stays the gate.
| Check | Fails when |
|---|---|
| log | the log is missing, broken, has no `init` or no `pack`; the tree lies in a forbidden area |
| assets | a file of the tree equals (SHA-256) a file of the game, `extracted/` or `decoded/` |
| markers | address annotations (`// FUNCTION: 0x...`, `// 0x<address>` lines), `stub!(0x...)`, Ghidra names (`FUN_...`, `iVar1`, `param_1`, `in_EAX`, `undefined4` ...) |
| tables | an embedded numeric table of >= `table_items` numbers or string table of >= `string_items` strings |
| strings | string literals of >= `min_string` characters shared with the reference total more than `string_bytes` |
| names | more than `names_pct` % of the tree's function definitions carry a name the analysts gave the original |
| similarity | more than `code_pct` % of the tree's code fingerprints, or `const_pct` % of its constant-sequence fingerprints, are found in the reference; or one file above `file_pct` % |
| notices | no LICENSE/COPYING or README at the top; libraries listed in the libraries file (`rewrite.libraries`, default `rewrite/libraries.json`) but no third-party notice. `libraries: 0` means that file lists none or does not exist: `libraries_file` names the file read |

Fingerprints: token 12-grams with identifiers abstracted and string contents kept, taken only where they hold
at least two significant numbers or strings (numbers >= 32, floats that are not small multiples of 1/4), then
winnowed (window 4); constant sequences are 5-grams of significant numbers in order, which survive translation
into another language. The reference is the decompilation (raw and named exports) plus any folder listed in
`reference` (folders matching `**/third_party/**`, `**/build/**`, `**/target/**` left out). The tree's own
`third_party/`, `vendor/`, `target/`, `build/` are not checked.

Calibration (a project whose reference also held matched C++ of the same game and a C++ rewrite translated
from it, both made with tooling this skill no longer has):
| Tree | Code | Constants | Names |
|---|---|---|---|
| a Rust rewrite translated from that C++ | 93 % | 98 % | 55 % |
| independent Rust crates for the same jobs as libraries inside the exe (a Vorbis decoder, a PNG decoder, an image library, a maths library, a WAV library) | 0 % | 0-14 % (worst file 38 %) | 7 % |
| the original C/C++ sources of three open-source libraries inside the exe | 0-5 % | 0-26 % | - |

The last row is the gate's limit: Ghidra's pseudocode looks so unlike source code that even the true
original scores low against it. Code translated from source-like C++ is caught (first row); code someone
wrote by reading the raw pseudocode might not be, and with only the decompilation in the reference the
code check is weaker than in that calibration (the constants check is not: constants survive any
rewording). Isolating the implementers (section 1) is what prevents copying; the gate is evidence.

A finding that is legitimate (a codec's 1,500-entry table in the tree's own code, a file name string the
format requires) goes into the allow file with a reason: `cleanroom/allow.json`,
`{"findings": [{"check": "tables", "file": "src/codec.rs", "line": 12, "reason": "..."}]}`. Allowed findings
are listed in the report with their reasons. The gate cannot see copying it has no fingerprint for (the same
algorithm re-expressed from memory, structure copied without constants). It also prints what only a person
can check (name and branding, the README's statement that the original game is required, the repository
history).

## 8. Settings (decomp.json `rewrite.cleanroom`)
| Key | Default |
|---|---|
| `dir`, `specs`, `log`, `allow` | `cleanroom`, `<dir>/specs`, `<dir>/log.jsonl`, `<dir>/allow.json` |
| `tree` | `rewrite/clean` |
| `private` | `[]`: more folders of code derived from the original (forbidden and in the reference) |
| `forbidden` | every binary's `decompiled`, `named` (and `reassembled` if set); `paths.src` if set, `paths.analysis`, `paths.formats` (the analysts' readers), `rewrite.oracle.dir` if set; `private`; `**/*.gpr`, `**/*.rep` (Ghidra projects) |
| `reference` | every binary's `decompiled` and `named`, `paths.src` if set, `private` |
| `reference_exclude` | `**/build/**`, `**/target/**`, `**/third_party/**`, `**/.git/**` |
| `tree_exclude` | `third_party/**`, `vendor/**`, `target/**`, `build/**`, `.git/**` (relative to the tree) |
| `assets` | `paths.game`, `paths.extracted`, `paths.decoded` |
| `names` | `<paths.analysis>/<binary name>/names_apply.json` for every binary (JSON maps, lists of `{name}`, or TSV with the name in column 2) |
| `require_log` | `true` |
| `thresholds` | `code_pct` 10, `const_pct` 20, `file_pct` 50, `file_min` 20, `names_pct` 30, `names_min` 20, `table_items` 1024, `string_items` 64, `string_bytes` 2048, `min_string` 8, `spec_overlap` 3, `spec_code_lines` 3 |
Patterns are project-relative; `*` stays within a folder, `**` spans folders, and a pattern also matches
everything below a folder it matches. The probe lives in `analysis/probe/` and is forbidden with the rest of
the analysis. Building the reference index takes about 20 s and 300 MB for 17,000 reference files.

## 9. Publishing
- The clean tree lives in its own repository whose history never held game data or derived code. If it
  did, start a new repository rather than rewriting history.
- README: what the project is, that it needs the user's own copy of the game (and which version), how to
  point it at the installation, that it is not affiliated with the game's owner. No logos, no screenshots of
  the original's art in the repository.
- LICENSE for the project's own code only; third-party notices for every library. The standard licence
  texts need a download or a local copy (e.g. one a package manager installed): ask before downloading.
- The user has played it, with sound: no trace checks the audio output (`harness.md` section 5), so step 9
  includes listening (music in menus and in play, sound effects, volume settings).
- `release_check.py` passes (or every remaining finding is allowed with a reason the user agrees with);
  go through its `manual` list with the user. Publishing is the user's decision and action.

## Checklist
- [ ] `cleanroom.py init` run at step 0; the log committed after every hand-over.
- [ ] Implementers are fresh sessions working in a separate folder; deny rules set; briefs name only the
      workspace and the clean tree.
- [ ] Every spec passed `cleanroom.py lint`; every hand-over went through `pack` or `record`; the skill's
      guides went in with `--kit` / `--skill-file`.
- [ ] Content in the exe listed and routed (data, extraction recipe, behaviour); texts shown to the player
      read by length and hash; `quoted_strings` well under the release budget before step 7.
- [ ] `cleanroom.py coverage` passes (every spec has a recorded scenario, or a waiver the user accepted).
- [ ] The clean tree has its own design; no address line or original name maps into it.
- [ ] Game data, including tables inside the original exe, is read from the user's installation at run time.
- [ ] Traces identical in every scenario, or remaining divergences documented and accepted.
- [ ] `release_check.py` run at the end of step 7 and every step-8 round (implementers: `--index`); it
      passes; the manual items, listening included, checked with the user; the user publishes.
