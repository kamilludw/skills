#!/usr/bin/env node
// Port of ../cleanroom.py (same command line, output and exit codes). Node built-ins only.
import fs from 'node:fs'
import path from 'node:path'
import * as L from './lib/rwlib.mjs'
import * as C from './lib/cleanlib.mjs'

const PROG = 'cleanroom'
const DOC = "Clean-room bookkeeping of the rewrite (references/cleanroom.md).\n\n  python3 -I cleanroom.py init     [--project DIR]\n  python3 -I cleanroom.py lint     FILE... [--project DIR] [--json OUT]\n  python3 -I cleanroom.py pack     --wave NAME --out DIR [INPUT...] [--skill-file PATH]... [--kit cpp|rust]\n                                   [--add] [--note TEXT] [--project DIR]\n  python3 -I cleanroom.py record   --wave NAME --event KIND [--note TEXT] [FILE...] [--project DIR]\n  python3 -I cleanroom.py coverage [--index FILE] [--json OUT] [--project DIR]\n  python3 -I cleanroom.py verify   [--project DIR]\n\nTwo kinds of agent work on a clean-room rewrite: analysts, who read the decompilation and write behaviour\nspecs in their own words, and implementers, who write the rewrite from those specs, the format docs and the\noracle's traces without ever seeing code derived from the original. This script keeps the two apart and\nkeeps the record. Settings: decomp.json \"rewrite.cleanroom\" (dir, specs, log, tree, forbidden, reference, ...;\ndefaults in references/cleanroom.md).\n  init      creates <dir>/specs, <dir>/questions, <dir>/README.md and the log <dir>/log.jsonl with an \"init\"\n            entry (the forbidden areas and the reference folders at that time; binaries added to decomp.json\n            later add their folders to the forbidden areas, which pack and record read each time). Exit 1 if\n            the log exists.\n  lint      checks spec files for copied code: Ghidra names (FUN_..., iVar1, param_1), fenced code blocks\n            tagged as C, C++, Rust or assembly, untagged blocks or loose text with >= spec_code_lines code-like\n            lines, and runs of tokens shared with the reference code (raw token 12-grams, winnowed; a file with\n            >= spec_overlap shared fingerprints fails). Also reports, without failing, the quoted strings\n            (\"...\", `...`) of >= min_string characters that are string literals of the reference: their total\n            counts against the release gate's string_bytes, so texts the game shows belong in the user's\n            files, read at run time (references/cleanroom.md section 5). Exit 0 clean, 1 findings.\n  pack      builds an implementer's workspace: copies every INPUT (files, or folders recursively) to\n            DIR/<project-relative path>, with INPUTS.json (paths, SHA-256, sizes) and RULES.md. Refused, with\n            nothing copied, when an input lies outside the project or in a forbidden area (by its path or its\n            real path), or a .md/.txt input fails lint. --skill-file PATH (a file or folder of this skill,\n            relative to the skill's folder, e.g. references/cpp.md) copies this skill's own guides and scripts\n            to DIR/skill/<PATH>, unlinted (they hold no game material); --kit cpp|rust adds the standard set\n            for implementers (the language guide, toolchains.md, harness.md, the build, run, compare and\n            release-check scripts, harness_core.h). --add packs into an existing workspace (one with\n            INPUTS.json): new files are added, same paths replaced, INPUTS.json merged. Every pack, and every\n            refusal, is a log entry.\n  record    appends another event to the log (question, answer, handoff, review, gate ...), with the SHA-256\n            of each FILE; the same checks as pack apply to the files.\n  coverage  the spec-to-scenario map (step 7's gate): reads the tables of <specs>/INDEX.md (or --index) that\n            have a \"Spec...\" and a \"Scenario...\" column; every spec file (*.md under <specs> but INDEX.md and\n            README.md) must be named in a row whose scenarios exist in rewrite.scenarios and are recorded in\n            the oracle's traces (rewrite.oracle.traces). A scenario cell lists names (01_title, 02_intro.txt;\n            commas or spaces); \"none: <reason>\" waives a spec with a written reason. Exit 0 covered, 1 gaps,\n            2 no index.\n  verify    checks the log: every line JSON, \"seq\" consecutive, \"prev\" the SHA-256 of the previous line.\n            Prints entries, head (the SHA-256 of the last line: the chain cannot protect the last line, git\n            does), events and waves. Exit 0 intact, 1 broken, 2 no log.\nLog lines are compact JSON: seq, recorded (UTC; SOURCE_DATE_EPOCH when set), event, ..., prev. Keep the log\nin git: it is the evidence of the process. Prints a JSON summary. Exit 2 on bad input.\nPython standard library only."
const FENCE_RE = /^(```+|~~~+)[ \t]*([^ \t`~]*)/
const CODE_LINE_RE = /(?:=|\w\(|->|::|\+\+|\[)[^\n]*;$|^[{}][ \t]*;?$|\{$|^(?:if|for|while|switch)[ \t]*\(|^(?:return|else)\b[^\n]*[;{]$/
const QUOTE_RE = /"([^"\n]+)"|\u201c([^\u201d\n]+)\u201d|`([^`\n]+)`/g
const CODE_LANGS = new Set(['c', 'h', 'cpp', 'c++', 'cc', 'cxx', 'hpp', 'rust', 'rs', 'asm', 'nasm', 'masm', 'x86', 's',
  'pseudocode', 'pseudo', 'ghidra', 'decompiled'])
const EVENT_RE = /^[a-z][a-z0-9_-]*$/
const LINT_EXTS = ['.md', '.markdown', '.txt']
const SKILL = L.dirname(L.SCRIPTS)
const SKIP_SKILL = ['__pycache__', '.pyc', '.DS_Store']
const KIT_COMMON = ['references/toolchains.md', 'references/harness.md', 'scripts/rwlib.py', 'scripts/wintools.py',
  'scripts/run_scenario.py', 'scripts/compare_traces.py', 'scripts/run_wine.py', 'scripts/play.sh',
  'scripts/build_libs.py', 'scripts/check_deps.sh', 'scripts/release_check.py', 'scripts/cleanlib.py',
  'scripts/harness/harness_core.h', 'scripts/harness/keysend.cpp', 'scripts/capi']
const KITS = {
  cpp: ['references/cpp.md', ...KIT_COMMON, 'scripts/cpp_build.py', 'scripts/msvc.sh', 'scripts/msvc_compat'],
  rust: ['references/rust.md', ...KIT_COMMON, 'scripts/rust_build.sh', 'scripts/rust_gnu', 'scripts/rust/template']
}

const README = `# Clean-room record

This folder holds the clean-room process of the rewrite (see the clean-room-game-rewrite skill,
references/cleanroom.md).

- \`specs/\`: behaviour specs written by analysts, in their own words. No code from the decompilation or the
  analysts' tools (format readers, the probe). Run \`cleanroom.py lint\` on every spec before it is handed over.
- \`questions/\`: implementers' written questions and the analysts' written answers.
- \`log.jsonl\`: every hand-over (\`cleanroom.py pack\` / \`record\`), hash-chained. Do not edit it.

Implementers never open the decompiled code, the Ghidra projects, the analysts' tools (format readers, the
probe) or the names maps, and never disassemble or dump the original executable. They work from their workspace
(made by \`pack\`), the traces of the oracle and the game's own data files, and write their own design; the
rewrite program itself may read the user's executable at run time where a spec says so.
`

const RULES = `# Rules for this workspace

You write the rewrite from the files in this folder: behaviour specs, format documents, traces of the
original game, answers to your questions, and this skill's own guides and scripts (skill/). Nothing else
from the project.

- Do not open, search, list or ask for: decompiled or disassembled code, Ghidra projects, the analysts'
  tools (format readers, the probe) or names maps. If you come across any of them, stop and tell the
  coordinator.
- The original executable: you may run it and watch it, and the rewrite program may open and read the
  user's exe at run time where a spec says so (offsets, layouts and hashes the spec gives: that is the
  program reading the user's own file). Do not disassemble, dump, search or otherwise study its bytes
  yourself, and do not copy anything from it into the source.
- Ask questions in writing through the coordinator; answers come back as new spec files.
- Choose your own design, names and structure. The behaviour must match the traces; the code should not
  resemble anything you were not given.
- Do not put game data (levels, text, graphics, sound, tables) into the source: read it from the user's
  own game files at run time.
- Commits: you may commit your work to the clean tree's own git repository (local commits; branches for
  waves), unless your brief says the coordinator commits. Never push, add a remote or publish anything.
- Downloads: only the pinned, SHA-256-checked library sources of libraries.json (build_libs.py fetch), and
  only once the coordinator says the user has approved them. Nothing else.
`

class InputError extends Error {}

function relp (project, p) {
  const r = C.rel(project, p)
  return [r, r !== null ? r : p]
}

export function lintText (text, corpus, th) {
  const out = []
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    const m = C.GHIDRA_RE.exec(line)
    if (m) out.push([i + 1, 'ghidra', `Ghidra name ${m[0]}`])
  })
  let fence = null
  const loose = []
  const close = (f) => {
    const [, lang, start, code] = f
    if (CODE_LANGS.has(lang)) out.push([start, 'code-block', `fenced ${lang} block`])
    else if (!['json', 'text', 'txt'].includes(lang) && code >= th.spec_code_lines) out.push([start, 'code-block', `block with ${code} code-like lines`])
  }
  lines.forEach((line, i) => {
    const n = i + 1
    const s = C.strip(line)
    if (fence === null) {
      const m = FENCE_RE.exec(s)
      if (m) { fence = [m[1], m[2].toLowerCase(), n, 0]; return }
      if (CODE_LINE_RE.test(s)) loose.push(n)
    } else {
      if (s.startsWith(fence[0]) && C.strip(s, '`~') === '') { close(fence); fence = null; return }
      if (CODE_LINE_RE.test(s)) fence[3]++
    }
  })
  if (fence !== null) close(fence)
  if (loose.length >= th.spec_code_lines) {
    out.push([loose[0], 'code-lines', `${loose.length} code-like lines outside code blocks (lines ${loose.slice(0, 10).join(', ')})`])
  }
  if (corpus !== null) {
    const fp = C.fileFingerprints(text, true)
    const hitSet = new Set(); let nHits = 0
    for (const [ln, h] of fp.raw) if (corpus.raw.has(h)) { hitSet.add(ln); nHits++ }
    const hits = [...hitSet].sort((a, b) => a - b)
    if (nHits >= th.spec_overlap) {
      out.push([hits[0], 'overlap', `${nHits} fingerprints shared with the reference code (lines ${hits.slice(0, 10).join(', ')})`])
    }
  }
  out.sort((a, b) => (a[0] - b[0]) || L.cmp(a[1], b[1]) || L.cmp(a[2], b[2]))
  return out
}

export function quotedShared (text, corpus, th) {
  const out = []; const seen = new Set()
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(QUOTE_RE)) {
      const v = m[1] || m[2] || m[3]
      if (C.cpLen(v) >= th.min_string && corpus.strings.has(v) && !seen.has(v)) { seen.add(v); out.push([i + 1, v]) }
    }
  })
  return out
}

class Linter {
  constructor (project, s) { this.project = project; this.s = s; this.corpus = null }
  lint (p) {
    if (this.corpus === null) this.corpus = new C.Corpus(this.project, this.s.reference, this.s.reference_exclude, true)
    return lintText(C.readText(p), this.corpus, this.s.thresholds)
  }

  quoted (p) { return quotedShared(C.readText(p), this.corpus, this.s.thresholds) }
}

const islink = p => { try { return fs.lstatSync(p).isSymbolicLink() } catch { return false } }
function realpath (p) { try { return fs.realpathSync(p) } catch { return L.abspath(p) } }

function checkInputs (project, s, paths, linter) {
  const files = []; const refused = []
  for (const p of paths) {
    const [r, shown] = relp(project, p)
    if (!fs.existsSync(p)) throw new InputError(`${shown}: no such file or folder`)
    if (r === null) { refused.push({ path: '<outside>/' + L.basename(L.abspath(p)), reason: 'outside the project' }); continue }
    const members = L.isdir(p) && !islink(p) ? C.walk(project, r) : [r]
    for (const m of members) {
      const a = L.join(project, m)
      let hit = C.globMatch(m, s.forbidden)
      const real = C.rel(project, realpath(a))
      if (!hit && real !== null) hit = C.globMatch(real, s.forbidden)
      if (hit) { refused.push({ path: m, reason: `forbidden area ${hit}` }); continue }
      if (real === null) { refused.push({ path: m, reason: 'its real path is outside the project' }); continue }
      if (LINT_EXTS.some(e => m.toLowerCase().endsWith(e))) {
        const found = linter.lint(a)
        if (found.length) {
          refused.push({ path: m, reason: 'lint: ' + found.slice(0, 5).map(f => `line ${f[0]} ${f[1]}: ${f[2]}`).join('; ') })
          continue
        }
      }
      files.push([m, a])
    }
  }
  const seen = new Set(); const uniq = []
  for (const [m, a] of files) if (!seen.has(m)) { seen.add(m); uniq.push([m, a]) }
  return [uniq, refused]
}
const entryInputs = files => files.map(([m, a]) => ({ path: m, sha256: L.sha256File(a), bytes: fs.statSync(a).size }))

function skillMembers (project, s, paths) {
  const out = []; const seen = new Set()
  for (const p of paths) {
    const r = C.strip(L.normpath(p.replaceAll('\\', '/')), '/')
    const a = L.join(SKILL, r)
    if (r.startsWith('..') || p.startsWith('/') || !fs.existsSync(a)) {
      throw new InputError(`--skill-file ${p}: not a file or folder of this skill (paths like references/cpp.md)`)
    }
    if (path.relative(realpath(SKILL), realpath(a)).startsWith('..')) throw new InputError(`--skill-file ${p}: its real path is outside the skill`)
    let members = []
    if (L.isdir(a)) {
      const walkDir = d => {
        const ents = fs.readdirSync(d).sort(L.cmp)
        const dirs = []; const files = []
        for (const n of ents) {
          const full = L.join(d, n)
          if (islink(full)) continue
          if (L.isdir(full)) { if (!SKIP_SKILL.includes(n)) dirs.push(n) } else files.push(n)
        }
        for (const f of files) if (!SKIP_SKILL.some(x => f.endsWith(x))) members.push(path.relative(SKILL, L.join(d, f)))
        for (const x of dirs) walkDir(L.join(d, x))
      }
      walkDir(a)
    } else members = [r]
    for (const m of members) {
      const ma = L.join(SKILL, m)
      const pr = C.rel(project, realpath(ma))
      if (pr !== null && C.globMatch(pr, s.forbidden)) throw new InputError(`--skill-file ${m}: lies in a forbidden area of the project`)
      if (!seen.has(m)) { seen.add(m); out.push([m, ma]) }
    }
  }
  return out
}
function mergeEntries (old, nu) {
  const by = new Map(); const order = []
  for (const x of old) { by.set(x.path, x); order.push(x.path) }
  for (const x of nu) { if (!by.has(x.path)) order.push(x.path); by.set(x.path, x) }
  return order.map(p => by.get(p))
}

function cmdInit (project, s) {
  const log = L.join(project, s.log)
  if (fs.existsSync(log)) {
    process.stderr.write(`${PROG}: error: ${s.log} exists: the clean room is already initialised\n`)
    return 1
  }
  const created = []
  for (const d of [s.dir, s.specs, s.dir + '/questions']) {
    if (!L.isdir(L.join(project, d))) { fs.mkdirSync(L.join(project, d), { recursive: true }); created.push(d + '/') }
  }
  const readme = L.join(project, s.dir, 'README.md')
  if (!fs.existsSync(readme)) { fs.writeFileSync(readme, README); created.push(s.dir + '/README.md') }
  fs.mkdirSync(L.dirname(log) || '.', { recursive: true })
  C.appendLog(log, new Map([['event', 'init'], ['tree', s.tree], ['forbidden', s.forbidden], ['reference', s.reference]]))
  created.push(s.log)
  process.stdout.write(L.dumps(new Map([['log', s.log], ['created', created]])) + '\n')
  return 0
}

function cmdLint (project, s, a) {
  if (!a.files.length) throw new InputError('lint needs at least one FILE')
  for (const p of a.files) if (!L.isfile(p)) throw new InputError(`${p}: not a file`)
  const linter = new Linter(project, s)
  const findings = []; const quoted = new Map()
  for (const p of a.files) {
    const shown = relp(project, p)[1]
    for (const [line, rule, detail] of linter.lint(p)) {
      findings.push(new Map([['file', shown], ['line', line], ['rule', rule], ['detail', detail]]))
      process.stderr.write(`${shown}:${line}: ${rule}: ${detail}\n`)
    }
    for (const [line, v] of linter.quoted(p)) if (!quoted.has(v)) quoted.set(v, [shown, line])
  }
  let qb = 0
  for (const v of quoted.keys()) qb += Buffer.byteLength(v, 'utf8')
  const budget = s.thresholds.string_bytes
  if (qb > budget) {
    process.stderr.write(`${PROG}: note: ${qb} bytes of quoted strings are string literals of the reference (the release ` +
      `gate allows ${budget} in the tree): texts the game shows are read from the user's files at run ` +
      'time (references/cleanroom.md section 5)\n')
  }
  const ex = [...quoted.entries()].sort((x, y) => L.cmp(x[1][0], y[1][0]) || x[1][1] - y[1][1] || L.cmp(x[0], y[0])).slice(0, 20)
    .map(([v, [f, ln]]) => new Map([['file', f], ['line', ln], ['text', C.cpSlice(v, 60)]]))
  const summary = new Map([['files', a.files.length], ['clean', !findings.length], ['findings', findings],
    ['reference_files', linter.corpus.files.length],
    ['quoted_strings', new Map([['shared', quoted.size], ['bytes', qb], ['release_budget', budget], ['examples', ex]])]])
  const text = L.dumps(summary)
  if (a.json) fs.writeFileSync(a.json, text + '\n')
  process.stdout.write(text + '\n')
  return findings.length ? 1 : 0
}

function needLog (project, s) {
  if (!fs.existsSync(L.join(project, s.log))) throw new InputError(`no clean-room log ${s.log}: run cleanroom.py init first`)
}

function refuse (project, s, a, event, refused) {
  C.appendLog(L.join(project, s.log), new Map([['event', 'refused'], ['for', event], ['wave', a.wave], ['note', a.note], ['refused', refused]]))
  for (const r of refused) process.stderr.write(`${PROG}: refused ${r.path}: ${r.reason}\n`)
  process.stdout.write(L.dumps(new Map([['event', event], ['wave', a.wave], ['refused', refused]])) + '\n')
  return 1
}

function cmdPack (project, s, a) {
  needLog(project, s)
  if (a.kit !== null && !Object.prototype.hasOwnProperty.call(KITS, a.kit)) throw new InputError(`--kit: one of ${Object.keys(KITS).sort(L.cmp).join(', ')}`)
  const skillPaths = [...(a.kit ? KITS[a.kit] : []), ...a.skill_file]
  if (!a.inputs.length && !skillPaths.length) throw new InputError('pack needs at least one INPUT, --skill-file or --kit')
  const out = a.out
  let prev = null
  if (fs.existsSync(out) && (!L.isdir(out) || fs.readdirSync(out).length)) {
    if (!a.add) throw new InputError(`${out} exists and is not an empty folder (--add packs into an existing workspace)`)
    try { prev = L.pyParse(fs.readFileSync(L.join(out, 'INPUTS.json')).toString('utf8')) } catch { throw new InputError(`${out}: --add needs a workspace made by pack (its INPUTS.json)`) }
  }
  const [outRel, outShown] = relp(project, out)
  if (outRel !== null && C.globMatch(outRel, s.forbidden)) throw new InputError(`${outShown} is inside a forbidden area`)
  const skill = skillMembers(project, s, skillPaths)
  const [files, refused] = checkInputs(project, s, a.inputs, new Linter(project, s))
  if (refused.length) return refuse(project, s, a, 'pack', refused)
  for (const [m, src] of files) {
    const dst = L.join(out, m)
    fs.mkdirSync(L.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
  }
  for (const [m, src] of skill) {
    const dst = L.join(out, 'skill', m)
    fs.mkdirSync(L.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
    fs.chmodSync(dst, fs.statSync(src).mode & 0o7777)
  }
  const inputs = entryInputs(files)
  const skillFiles = entryInputs(skill)
  let listing, skillAll
  if (prev !== null) {
    listing = new Map([['wave', a.wave], ['note', a.note || (prev.note === undefined ? '' : prev.note)], ['inputs', mergeEntries(prev.inputs || [], inputs)]])
    skillAll = mergeEntries(prev.skill_files || [], skillFiles)
  } else {
    listing = new Map([['wave', a.wave], ['note', a.note], ['inputs', inputs]])
    skillAll = skillFiles
  }
  if (skillAll.length) listing.set('skill_files', skillAll)
  fs.writeFileSync(L.join(out, 'INPUTS.json'), L.dumps(listing) + '\n')
  fs.writeFileSync(L.join(out, 'RULES.md'), RULES)
  const entry = new Map([['event', 'pack'], ['wave', a.wave], ['note', a.note],
    ['out', outRel !== null ? outRel : '<outside>/' + L.basename(L.abspath(out))], ['inputs', inputs]])
  if (skillFiles.length) entry.set('skill_files', skillFiles)
  if (prev !== null) entry.set('added', true)
  const e = C.appendLog(L.join(project, s.log), entry)
  const summary = new Map([['event', 'pack'], ['seq', e.get('seq')], ['wave', a.wave], ['out', e.get('out')],
    ['files', inputs.length], ['bytes', inputs.reduce((t, x) => t + x.bytes, 0)]])
  if (skillFiles.length) summary.set('skill_files', skillFiles.length)
  if (prev !== null) summary.set('added', true)
  process.stdout.write(L.dumps(summary) + '\n')
  return 0
}

function cmdRecord (project, s, a) {
  needLog(project, s)
  if (!EVENT_RE.test(a.event) || ['init', 'pack', 'refused'].includes(a.event)) {
    throw new InputError('--event: a lower-case word other than init, pack and refused, e.g. question, answer')
  }
  const [files, refused] = a.files.length ? checkInputs(project, s, a.files, new Linter(project, s)) : [[], []]
  if (refused.length) return refuse(project, s, a, a.event, refused)
  const inputs = entryInputs(files)
  const e = C.appendLog(L.join(project, s.log), new Map([['event', a.event], ['wave', a.wave], ['note', a.note], ['inputs', inputs]]))
  process.stdout.write(L.dumps(new Map([['event', a.event], ['seq', e.get('seq')], ['wave', a.wave], ['files', inputs.length]])) + '\n')
  return 0
}

function tableCells (line) {
  let t = C.strip(line)
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|')) t = t.slice(0, -1)
  return t.split('|').map(c => C.strip(c))
}
const SEP_RE = /^\|?[ \t]*:?-{3,}/
const SPEC_REF_RE = /[A-Za-z0-9_./-]+\.md/g
const SCEN_RE = /^[A-Za-z0-9_.-]+$/

function cmdCoverage (project, s, a) {
  const [, rw] = L.loadConfig(project)
  const specs = C.strip(s.specs, '/')
  const index = a.index || specs + '/INDEX.md'
  const indexAbs = index.startsWith('/') ? index : L.join(project, index)
  const indexRel = relp(project, indexAbs)[1]
  if (!L.isfile(indexAbs)) throw new InputError(`${indexRel}: no index (a table with a Spec and a Scenarios column, references/cleanroom.md section 2)`)
  const scenDir = rw.scenarios === undefined ? 'rewrite/harness/scenarios' : rw.scenarios
  const scenParent = L.dirname(scenDir.replace(/\/+$/, ''))
  const traces = L.get(rw, 'oracle.traces') || (scenParent ? scenParent + '/oracle' : 'oracle')
  const specFiles = L.isdir(L.join(project, specs))
    ? C.walk(project, specs).filter(m => m.toLowerCase().endsWith('.md') && !['index.md', 'readme.md'].includes(L.basename(m).toLowerCase())).map(m => m.slice(specs.length + 1))
    : []
  const base = C.rel(project, L.dirname(L.abspath(indexAbs)))
  const rows = new Map()
  const unknownSpecs = []; let tables = 0
  const lines = C.readText(indexAbs).split('\n')
  let i = 0
  while (i < lines.length) {
    const line = C.strip(lines[i])
    const cols = line.startsWith('|') ? tableCells(line).map(c => C.strip(c.toLowerCase(), '*` ')) : []
    const sc = cols.findIndex(c => c.startsWith('spec'))
    const nc = cols.findIndex(c => c.startsWith('scenario'))
    if (sc < 0 || nc < 0 || i + 1 >= lines.length || !SEP_RE.test(C.strip(lines[i + 1]))) { i++; continue }
    tables++
    i += 2
    while (i < lines.length && C.strip(lines[i]).startsWith('|')) {
      const cells = tableCells(lines[i])
      i++
      if (cells.length <= Math.max(sc, nc)) continue
      const refs = []
      for (const r of cells[sc].match(SPEC_REF_RE) || []) {
        const full = base !== null ? L.normpath((base ? base + '/' : '') + r) : r
        const sub = full.slice(specs.length + 1)
        if (full.startsWith(specs + '/') && specFiles.includes(sub)) { if (!refs.includes(sub)) refs.push(sub) } else if (!unknownSpecs.includes(r)) unknownSpecs.push(r)
      }
      const cell = cells[nc]
      const waived = cell.toLowerCase().startsWith('none')
      const names = []
      if (!waived) {
        for (let tok of cell.split(/[,;\s]+/)) {
          tok = C.strip(tok, '`*[]()')
          if (tok.endsWith('.txt')) tok = tok.slice(0, -4)
          if (tok && tok !== '-' && tok !== '\u2014' && SCEN_RE.test(tok) && !names.includes(tok)) names.push(tok)
        }
      }
      for (const r of refs) {
        if (!rows.has(r)) rows.set(r, { scenarios: [], waived: null })
        const e = rows.get(r)
        for (const n of names) if (!e.scenarios.includes(n)) e.scenarios.push(n)
        if (waived && e.waived === null) e.waived = cell
      }
    }
  }
  if (!tables) throw new InputError(`${indexRel}: no table with a Spec and a Scenarios column`)
  const scenAbs = L.projectPath(project, scenDir)
  const trAbs = L.projectPath(project, traces)
  const known = L.isdir(scenAbs) ? fs.readdirSync(scenAbs).filter(f => f.endsWith('.txt')).map(f => f.slice(0, -4)).sort(L.cmp) : []
  const used = []; const unknownScen = []; const notRecorded = []; const waivedList = []; const noScen = []; let covered = 0
  for (const sp of specFiles) {
    const e = rows.get(sp)
    if (e === undefined) continue
    let good = 0
    for (const n of e.scenarios) {
      if (!known.includes(n)) { unknownScen.push(new Map([['spec', sp], ['scenario', n]])); continue }
      if (!used.includes(n)) used.push(n)
      if (!L.isfile(L.join(trAbs, n + '.trace'))) { if (!notRecorded.includes(n)) notRecorded.push(n); continue }
      good++
    }
    if (good) covered++
    else if (e.waived !== null && !e.scenarios.length) waivedList.push(new Map([['spec', sp], ['reason', e.waived]]))
    else if (!e.scenarios.length) noScen.push(sp)
  }
  const notInIndex = specFiles.filter(sp => !rows.has(sp))
  const ok = !(notInIndex.length || noScen.length || unknownSpecs.length || unknownScen.length || notRecorded.length)
  for (const sp of notInIndex) process.stderr.write(`${PROG}: ${sp}: not in the index\n`)
  for (const sp of noScen) process.stderr.write(`${PROG}: ${sp}: no scenario\n`)
  for (const r of unknownSpecs) process.stderr.write(`${PROG}: ${r}: named in the index, but no such spec under ${specs}\n`)
  for (const x of unknownScen) process.stderr.write(`${PROG}: ${x.get('spec')}: unknown scenario ${x.get('scenario')}\n`)
  for (const n of notRecorded) process.stderr.write(`${PROG}: scenario ${n}: no oracle trace (record_oracle.py)\n`)
  const summary = new Map([['index', indexRel], ['scenarios_dir', scenDir], ['traces_dir', traces], ['specs', specFiles.length],
    ['covered', covered], ['waived', waivedList], ['not_in_index', notInIndex], ['no_scenario', noScen],
    ['unknown_specs', unknownSpecs], ['unknown_scenarios', unknownScen], ['not_recorded', notRecorded],
    ['unused_scenarios', known.filter(n => !used.includes(n))], ['ok', ok]])
  const text = L.dumps(summary)
  if (a.json) fs.writeFileSync(a.json, text + '\n')
  process.stdout.write(text + '\n')
  return ok ? 0 : 1
}

function cmdVerify (project, s) {
  const p = L.join(project, s.log)
  const v = C.verifyLog(p)
  v.set('log', s.log)
  for (const x of v.get('problems')) process.stderr.write(`${s.log}: ${x}\n`)
  process.stdout.write(L.dumps(v) + '\n')
  if (!fs.existsSync(p)) return 2
  return v.get('ok') ? 0 : 1
}

const COMMANDS = {
  init: [cmdInit, [], []],
  lint: [cmdLint, [['--json', 'str', null]], [['files', '*']]],
  pack: [cmdPack, [['--wave', 'str', L.REQUIRED], ['--out', 'str', L.REQUIRED], ['--note', 'str', ''],
    ['--skill-file', 'list', null], ['--kit', 'str', null], ['--add', 'flag', false]], [['inputs', '*']]],
  record: [cmdRecord, [['--wave', 'str', L.REQUIRED], ['--event', 'str', L.REQUIRED], ['--note', 'str', '']], [['files', '*']]],
  coverage: [cmdCoverage, [['--index', 'str', null], ['--json', 'str', null]], []],
  verify: [cmdVerify, [], []]
}

function main (argv) {
  if (!argv.length || argv[0] === '-h' || argv[0] === '--help') {
    if (argv.length) { process.stdout.write(DOC + '\n'); return 0 }
    process.stderr.write(`${PROG}: error: missing command (${Object.keys(COMMANDS).join(', ')})\n`)
    return 2
  }
  const cmd = argv[0]
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, cmd)) {
    process.stderr.write(`${PROG}: error: unknown command ${cmd} (${Object.keys(COMMANDS).join(', ')})\n`)
    return 2
  }
  const [fn, opts, pos] = COMMANDS[cmd]
  const a = L.parseArgs(PROG, DOC, argv.slice(1), [['--project', 'str', '.'], ...opts], pos)
  const project = L.abspath(a.project)
  try {
    const s = C.settings(project)
    return fn(project, s, a)
  } catch (e) {
    if (!(e instanceof InputError) && !(e instanceof SyntaxError)) throw e
    process.stderr.write(`${PROG}: error: ${e.message}\n`)
    return 2
  }
}

process.exitCode = main(process.argv.slice(2))
