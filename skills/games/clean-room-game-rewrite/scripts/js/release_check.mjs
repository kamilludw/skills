#!/usr/bin/env node
// Port of ../release_check.py (same command line, output and exit codes). Node built-ins only.
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import * as L from './lib/rwlib.mjs'
import * as C from './lib/cleanlib.mjs'

const PROG = 'release_check'
const DOC = "The release gate of a clean-room rewrite (references/cleanroom.md): may this source tree be published?\n\n  python3 -I release_check.py [TREE] [--project DIR] [--json OUT] [--quiet] [--assets DIR]...\n  python3 -I release_check.py --write-index FILE [--project DIR]\n  python3 -I release_check.py TREE --index FILE [--json OUT] [--quiet] [--assets DIR]...\n\nTREE (default: decomp.json \"rewrite.cleanroom.tree\", else rewrite/clean) is the source that would be published:\na folder inside the project (files are named project-relative) or outside it (files are named from the tree's\nown folder name, e.g. tree/src/main.cpp; the forbidden-area test does not apply). Files matching\n\"tree_exclude\" (default third_party/, vendor/, target/, build/, .git/) are not checked. Settings come from\ndecomp.json \"rewrite.cleanroom\" (keys and defaults in references/cleanroom.md). Checks:\n  log         the clean-room log verifies (hash chain intact, an init and at least one pack entry)\n  assets      no file equals (SHA-256) a file of the game, extracted or decoded folders (\"assets\"), or of\n              an --assets folder\n  markers     no address annotations (// FUNCTION: 0x..., // 0x<address> lines), stub!(0x..), and no Ghidra\n              names (FUN_, DAT_, undefined4, iVar1, param_1, in_EAX ...) anywhere in a source file\n  tables      no embedded numeric table of >= table_items numbers or string table of >= string_items strings\n              (game data is read from the user's own files at run time)\n  strings     string literals of >= min_string characters shared with the reference: <= string_bytes in total\n  names       function definitions named like a name the analysts gave the original (\"names\" files): <= names_pct %\n              (applies from names_min definitions on)\n  similarity  fingerprints of the tree found in the reference code (the decompilation, raw and named, and any\n              other folder listed in \"reference\"): code (token 12-grams, identifiers abstracted, with at least two\n              significant numbers or strings, winnowed) <= code_pct %, constant sequences (5-grams of numbers\n              >= 32 or non-trivial floats) <= const_pct %, and no file with >= file_min fingerprints above\n              file_pct %\n  notices     a LICENSE (or COPYING) and a README at the top of the tree; with libraries in the libraries file\n              (decomp.json rewrite.libraries, default rewrite/libraries.json; reported as \"libraries_file\"), a\n              third-party notice (THIRD_PARTY*, LICENSES*, NOTICE*)\nAn allow file (\"allow\", default cleanroom/allow.json: {\"findings\": [{\"check\", \"file\", \"line\"?, \"reason\"}]})\naccepts single findings with a written reason; they are listed under \"allowed\".\n--write-index FILE (the coordinator) writes the reference as one-way hashes only - code and constant\nfingerprints, SHA-256 prefixes of the reference's strings and of the original's names - with the thresholds,\nthe allow list and the number of libraries: no code, text or names in readable form. FILE may go into an\nimplementer workspace (cleanroom.py pack). --index FILE (an implementer) runs every check but log against\nthat index, without the project: assets only against --assets folders (e.g. the user's game folder).\nThe coordinator's full run stays the release gate. Prints findings to stderr (unless --quiet) and a JSON\nsummary: passed, mode (full or index), tree, files, checks {name: {passed, findings_total, findings (the\nfirst 200), ...}}, allowed, manual (what no script can check).\nExit 0 passed, 1 failed, 2 bad input. Python standard library only."
const MANUAL = [
  'the name and the README do not suggest the rewrite is the original or endorsed by its owner; ' +
  'no logos or artwork of the original',
  'the README says that the original game is required and not included',
  'the licence of the rewrite covers only the rewrite\'s own code',
  'no game data, saves, screenshots or recordings of the original in the repository history either',
  'the clean-room log was kept for every implementer and the specs went through cleanroom.py lint',
  'the user played the rewrite and heard its music and sound effects (traces hold the sound state, not the ' +
  'audio output)'
]
const MAX_FINDINGS = 200
const CHECKS = ['log', 'assets', 'markers', 'tables', 'strings', 'names', 'similarity', 'notices']

class InputError extends Error {}
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)

function loadJson (project, p) {
  try { return L.pyParse(fs.readFileSync(L.join(project, p)).toString('utf8')) } catch { throw new InputError(`${p}: not a readable JSON file`) }
}
function loadAllow (project, p) {
  if (!fs.existsSync(L.join(project, p))) return []
  const d = loadJson(project, p)
  const items = isObj(d) ? d.findings : undefined
  if (!Array.isArray(items)) throw new InputError(`${p}: expected {"findings": [...]}`)
  items.forEach((a, i) => {
    if (!isObj(a) || !a.check || !a.file || !C.strip(a.reason === undefined || a.reason === null ? '' : L.pyStr(a.reason)).length) {
      throw new InputError(`${p}: finding ${i} needs "check", "file" and a non-empty "reason"`)
    }
  })
  return items
}
export const normalizeName = n => n.replaceAll('_', '').toLowerCase()
export const digest = text => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
function countLibraries (project, libs) {
  if (!libs || !fs.existsSync(L.join(project, libs))) return 0
  try {
    const ld = L.pyParse(fs.readFileSync(L.join(project, libs)).toString('utf8'))
    return isObj(ld) && Array.isArray(ld.libraries) ? ld.libraries.length : (isObj(ld) && isObj(ld.libraries) ? Object.keys(ld.libraries).length : 0)
  } catch { return 0 }
}
function writeIndex (project, s, out) {
  const th = s.thresholds
  const corpus = new C.Corpus(project, s.reference, s.reference_exclude)
  const names = loadNames(project, s.names)
  const libs = s.libraries
  const num = (x, y) => x - y
  const idx = new Map([
    ['format', 'release-index 1'],
    ['about', "one-way hashes of the reference code, its strings and the original's names (release_check.py --index); no code, text or names"],
    ['thresholds', th], ['reference_files', corpus.files.length], ['reference_missing', corpus.missing],
    ['libraries', new Map([['file', libs], ['count', countLibraries(project, libs)]])],
    ['allow', loadAllow(project, s.allow)],
    ['code', [...corpus.code].sort(num)], ['consts', [...corpus.consts].sort(num)],
    ['strings', [...new Set([...corpus.strings].filter(x => C.cpLen(x) >= th.min_string).map(digest))].sort(L.cmp)],
    ['names', [...new Set([...names].map(digest))].sort(L.cmp)]])
  L.makedirs(L.dirname(L.abspath(out)))
  fs.writeFileSync(out, C.compact(idx) + '\n')
  process.stdout.write(L.dumps(new Map([['index', out], ['reference_files', corpus.files.length], ['code', idx.get('code').length],
    ['consts', idx.get('consts').length], ['strings', idx.get('strings').length], ['names', idx.get('names').length]])) + '\n')
  return 0
}
function loadIndex (p) {
  let d
  try { d = L.pyParse(fs.readFileSync(p).toString('utf8')) } catch { throw new InputError(`${p}: not a readable JSON file`) }
  if (!isObj(d) || d.format !== 'release-index 1') throw new InputError(`${p}: not a release index (release_check.py --write-index)`)
  return d
}
class IndexCorpus {
  constructor (d) {
    this.files = new Array(Number(d.reference_files || 0)).fill(null)
    this.missing = d.reference_missing || []
    this.code = new Set((d.code || []).map(Number)); this.consts = new Set((d.consts || []).map(Number))
    this.digests = new Set(d.strings || [])
  }

  hasString (sv) { return this.digests.has(digest(sv)) }
}
function loadNames (project, files) {
  const out = new Set()
  for (const f of files) {
    const p = L.join(project, f)
    if (!fs.existsSync(p)) continue
    const vals = []
    if (f.endsWith('.json')) {
      const d = loadJson(project, f)
      const items = isObj(d) ? Object.values(d) : (Array.isArray(d) ? d : [])
      for (let v of items) {
        if (isObj(v)) v = v.name
        if (typeof v === 'string') vals.push(v)
      }
    } else {
      for (const line of C.readText(p).split('\n')) {
        const cols = line.replace(/\r+$/, '').split('\t')
        if (cols.length >= 2) vals.push(cols[1])
      }
    }
    for (const v of vals) {
      if (['FUN_', 'thunk_', 'FID_conflict', 'LAB_', 'DAT_', 'switchD_'].some(x => v.startsWith(x))) continue
      const parts = v.split('::')
      const n = normalizeName(parts[parts.length - 1])
      if (C.cpLen(n) >= 6) out.add(n)
    }
  }
  return out
}
export function functionDefs (toks, rust) {
  const out = []
  const n = toks.length
  for (let i = 0; i < n; i++) {
    const [kind, t, ln] = toks[i]
    if (rust) {
      if (kind === 'ident' && t === 'fn' && i + 1 < n && toks[i + 1][0] === 'ident') out.push([toks[i + 1][1], toks[i + 1][2]])
      continue
    }
    if (kind !== 'ident' || C.NOT_FN.has(t) || i + 1 >= n || toks[i + 1][1] !== '(') continue
    if (i && ['.', '->', '=', 'new', 'return', 'else'].includes(toks[i - 1][1])) continue
    let depth = 0; let j = i + 1
    while (j < n) {
      const x = toks[j][1]
      if (x === '(') depth++
      else if (x === ')') { depth--; if (depth === 0) break } else if ((x === ';' || x === '{' || x === '}') && depth > 0) { j = n; break }
      j++
    }
    j++
    while (j < n && toks[j][0] === 'ident' && C.FN_SKIP.has(toks[j][1])) j++
    if (j < n && toks[j][1] === '{') out.push([t, ln])
  }
  return out
}
export function tables (toks, th) {
  const out = []
  const numOk = new Set([',', '-', '{', '}', '[', ']', '(', ')'])
  const strOk = new Set([',', '{', '}', '[', ']', '&'])
  for (const [kindName, item, ok, limit] of [['numbers', 'number', numOk, th.table_items], ['strings', 'string', strOk, th.string_items]]) {
    let count = 0; let start = null
    for (const [kind, t, ln] of [...toks, ['end', '', 0]]) {
      if (kind === item) { if (start === null) start = ln; count++ } else if (kind === 'punct' && ok.has(t)) continue
      else {
        if (count >= limit) out.push([kindName, count, start])
        count = 0; start = null
      }
    }
  }
  return out
}
const pct = (a, b) => (b ? Math.floor(a * 100 / b) : 0)
const loc = (f) => (f.line ? ':' + f.line : '')

function main (argv) {
  const a = L.parseArgs(PROG, DOC, argv, [['--project', 'str', '.'], ['--json', 'str', null], ['--quiet', 'flag', false],
    ['--write-index', 'str', null], ['--index', 'str', null], ['--assets', 'list', null]], [['tree', '?']])
  const project = L.abspath(a.project)
  let s, th, allow, names
  let index = null
  try {
    s = C.settings(project)
    if (a.write_index) return writeIndex(project, s, a.write_index)
    if (a.index) {
      index = loadIndex(a.index)
      s.thresholds = { ...s.thresholds, ...(isObj(index.thresholds) ? index.thresholds : {}) }
      for (const k of Object.keys(s.thresholds)) s.thresholds[k] = L.num(s.thresholds[k])
      allow = index.allow || []
      names = new Set(index.names || [])
    } else {
      allow = loadAllow(project, s.allow)
      names = loadNames(project, s.names)
    }
    th = s.thresholds
  } catch (e) {
    if (!(e instanceof InputError) && !(e instanceof SyntaxError)) throw e
    process.stderr.write(`${PROG}: error: ${e.message}\n`)
    return 2
  }
  const tree = a.tree !== null && a.tree !== undefined ? a.tree : s.tree
  const treeAbs = L.abspath(L.join(project, tree))
  if (!L.isdir(treeAbs) || treeAbs === project) {
    process.stderr.write(`${PROG}: error: ${tree}: not a folder (inside or outside the project, not the project itself)\n`)
    return 2
  }
  let treeRel = C.rel(project, treeAbs)
  const outside = treeRel === null
  let root = project
  if (outside) { root = L.dirname(treeAbs); treeRel = L.basename(treeAbs) }
  const hit = outside ? null : C.globMatch(treeRel, s.forbidden)
  const files = C.walk(root, treeRel, s.tree_exclude.map(x => treeRel + '/' + x))
  const checks = new Map(CHECKS.map(c => [c, new Map([['passed', true], ['findings', []]])]))
  const find = (check, file, line, detail) => checks.get(check).get('findings').push({ file, line, detail })
  const upd = (check, obj) => { for (const [k, v] of Object.entries(obj)) checks.get(check).set(k, v) }

  if (hit) find('log', treeRel, 0, `the tree is inside a forbidden area (${hit}): it is not a clean-room tree`)

  if (index !== null) upd('log', { skipped: 'index mode: the coordinator checks the log in the full run' })
  else {
    const v = C.verifyLog(L.join(project, s.log))
    upd('log', { entries: v.get('entries'), events: v.get('events'), waves: v.get('waves') })
    if (s.require_log) {
      for (const p of v.get('problems')) find('log', s.log, 0, p)
      if (v.get('entries') && !v.get('events').get('pack')) find('log', s.log, 0, 'no pack entry: no implementer workspace was recorded')
    }
  }

  const sizes = new Map()
  for (const f of files) {
    const z = fs.statSync(L.join(root, f)).size
    if (!sizes.has(z)) sizes.set(z, [])
    sizes.get(z).push(f)
  }
  let assetFiles = 0
  const treeHash = new Map()
  const assetDirs = index !== null ? [] : s.assets.map(d => [project, d])
  for (const d0 of a.assets) { const d = L.abspath(d0); assetDirs.push([L.dirname(d), L.basename(d)]) }
  for (const [base, d] of assetDirs) {
    if (!fs.existsSync(L.join(base, d))) continue
    for (const g of C.walk(base, d)) {
      assetFiles++
      const size = fs.statSync(L.join(base, g)).size
      if (size === 0 || !sizes.has(size)) continue
      const gh = L.sha256File(L.join(base, g))
      for (const f of sizes.get(size)) {
        if (!treeHash.has(f)) treeHash.set(f, L.sha256File(L.join(root, f)))
        if (treeHash.get(f) === gh) find('assets', f, 0, `identical to ${g}`)
      }
    }
  }
  upd('assets', { asset_files: assetFiles })

  let corpus, hasString, hasName
  if (index !== null) {
    corpus = new IndexCorpus(index)
    hasString = sv => corpus.hasString(sv)
    hasName = n => names.has(digest(n))
  } else {
    corpus = new C.Corpus(project, s.reference, s.reference_exclude)
    hasString = sv => corpus.strings.has(sv)
    hasName = n => names.has(n)
  }
  upd('similarity', { reference_files: corpus.files.length, reference_missing: corpus.missing })
  const tot = { code: [0, 0], consts: [0, 0] }
  const perFile = []
  const sharedStrings = new Map()
  let defsTotal = 0; let defsShared = 0; const sharedExamples = []
  for (const f of files) {
    const p = L.join(root, f)
    if (!C.isCode(f) || !C.isText(p)) continue
    const text = C.readText(p)
    text.split('\n').forEach((line, i) => {
      let m = C.GHIDRA_RE.exec(line)
      if (m) find('markers', f, i + 1, `Ghidra name ${m[0]}`)
      m = C.STUB_RE.exec(line)
      if (m) find('markers', f, i + 1, `address stub ${m[0]}`)
    })
    const fp = C.fileFingerprints(text)
    for (const [kind, t, ln] of C.tokens(text)) {
      if (kind !== 'comment') continue
      t.split('\n').forEach((cl0, k) => {
        const cl = C.strip(cl0)
        if (C.ADDR_COMMENT_RE.test(cl)) find('markers', f, ln + k, `address annotation: ${C.cpSlice(cl, 80)}`)
      })
    }
    for (const [kind, count, ln] of tables(fp.toks, th)) find('tables', f, ln, `embedded table of ${count} ${kind}`)
    for (const [lit, ln] of fp.strings) {
      const sv = C.stringValue(lit)
      if (C.cpLen(sv) >= th.min_string && hasString(sv) && !sharedStrings.has(sv)) sharedStrings.set(sv, [f, ln])
    }
    const fc = [fp.code.filter(([, h]) => corpus.code.has(h)).length, fp.code.length]
    const fk = [fp.consts.filter(([, h]) => corpus.consts.has(h)).length, fp.consts.length]
    tot.code[0] += fc[0]; tot.code[1] += fc[1]; tot.consts[0] += fk[0]; tot.consts[1] += fk[1]
    const nFp = fc[1] + fk[1]
    if (nFp) perFile.push(new Map([['file', f], ['fingerprints', nFp], ['shared', fc[0] + fk[0]], ['pct', pct(fc[0] + fk[0], nFp)]]))
    for (const [name, ln] of functionDefs(fp.toks, f.endsWith('.rs'))) {
      const nn = normalizeName(name)
      if (C.cpLen(nn) < 6) continue
      defsTotal++
      if (hasName(nn)) {
        defsShared++
        if (sharedExamples.length < 20) sharedExamples.push(`${f}:${ln} ${name}`)
      }
    }
  }

  let sb = 0
  for (const x of sharedStrings.keys()) sb += Buffer.byteLength(x, 'utf8')
  upd('strings', { shared_strings: sharedStrings.size, shared_bytes: sb })
  if (sb > th.string_bytes) {
    const items = [...sharedStrings.entries()].sort((x, y) => L.cmp(x[1][0], y[1][0]) || x[1][1] - y[1][1] || L.cmp(x[0], y[0]))
    for (const [sv, [f, ln]] of items.slice(0, 50)) find('strings', f, ln, `string shared with the reference: "${C.cpSlice(sv, 60)}"`)
    find('strings', treeRel, 0, `${sb} bytes of string literals shared with the reference (max ${th.string_bytes})`)
  }

  upd('names', { definitions: defsTotal, shared: defsShared, pct: pct(defsShared, defsTotal), examples: sharedExamples, names_known: names.size })
  if (defsTotal >= th.names_min && defsShared * 100 > th.names_pct * defsTotal) {
    find('names', treeRel, 0, `${defsShared} of ${defsTotal} function definitions (${pct(defsShared, defsTotal)}%) carry a name of the original (max ${th.names_pct}%)`)
  }

  perFile.sort((x, y) => (y.get('pct') - x.get('pct')) || L.cmp(x.get('file'), y.get('file')))
  upd('similarity', {
    code: new Map([['fingerprints', tot.code[1]], ['shared', tot.code[0]], ['pct', pct(...tot.code)]]),
    consts: new Map([['fingerprints', tot.consts[1]], ['shared', tot.consts[0]], ['pct', pct(...tot.consts)]]),
    top_files: perFile.slice(0, 10)
  })
  if (!corpus.files.length) find('similarity', treeRel, 0, `no reference code found (${index !== null ? a.index : s.reference.join(', ')}): nothing to compare against`)
  for (const [k, lim] of [['code', th.code_pct], ['consts', th.const_pct]]) {
    const [sh, n] = tot[k]
    if (sh * 100 > lim * n) find('similarity', treeRel, 0, `${k} fingerprints: ${sh} of ${n} (${pct(sh, n)}%) found in the reference (max ${lim}%)`)
  }
  for (const x of perFile) {
    if (x.get('fingerprints') >= th.file_min && x.get('shared') * 100 > th.file_pct * x.get('fingerprints')) {
      find('similarity', x.get('file'), 0, `${x.get('shared')} of ${x.get('fingerprints')} fingerprints (${x.get('pct')}%) found in the reference (max ${th.file_pct}%)`)
    }
  }

  const low = fs.readdirSync(treeAbs).sort(L.cmp).map(t => t.toLowerCase())
  if (!low.some(t => ['license', 'licence', 'copying', 'unlicense'].some(x => t.startsWith(x)))) find('notices', treeRel, 0, 'no LICENSE or COPYING file at the top of the tree')
  if (!low.some(t => t.startsWith('readme'))) find('notices', treeRel, 0, 'no README at the top of the tree')
  let libs, nlibs
  if (index !== null) {
    const il = isObj(index.libraries) ? index.libraries : {}
    libs = il.file === undefined ? null : il.file
    nlibs = Number(il.count || 0)
  } else {
    libs = s.libraries
    nlibs = countLibraries(project, libs)
  }
  upd('notices', { libraries: nlibs, libraries_file: libs })
  if (nlibs && !low.some(t => ['third_party', 'third-party', 'thirdparty', 'licenses', 'notice'].some(x => t.startsWith(x)))) {
    find('notices', treeRel, 0, `${nlibs} libraries in ${libs} but no third-party notice (THIRD_PARTY*, LICENSES*, NOTICE*)`)
  }

  const allowed = []
  for (const c of CHECKS) {
    const keep = []
    for (const fnd of checks.get(c).get('findings')) {
      const ok = allow.find(al => al.check === c && al.file === fnd.file && (al.line === undefined ? fnd.line : L.num(al.line)) === fnd.line)
      if (ok) allowed.push({ check: c, file: fnd.file, line: fnd.line, detail: fnd.detail, reason: ok.reason })
      else keep.push(fnd)
    }
    const ch = checks.get(c)
    ch.set('passed', !keep.length)
    ch.set('findings_total', keep.length)
    ch.set('findings', keep.slice(0, MAX_FINDINGS))
  }
  const passed = CHECKS.every(c => checks.get(c).get('passed'))
  if (!a.quiet) {
    for (const c of CHECKS) {
      const ch = checks.get(c)
      if (ch.get('findings_total') > MAX_FINDINGS) process.stderr.write(`${c}: ${ch.get('findings_total')} findings, the first ${MAX_FINDINGS} shown\n`)
      for (const fnd of ch.get('findings')) process.stderr.write(`${c}: ${fnd.file}${loc(fnd)}: ${fnd.detail}\n`)
    }
    const failed = CHECKS.filter(c => !checks.get(c).get('passed'))
    process.stderr.write(`${PROG}: ${passed ? 'PASSED' : `FAILED (${failed.join(', ')})`}\n`)
  }
  const summary = new Map([['passed', passed], ['mode', index !== null ? 'index' : 'full'],
    ['tree', outside ? '<outside>/' + treeRel : treeRel], ['files', files.length], ['checks', checks], ['allowed', allowed], ['manual', MANUAL]])
  const text = L.dumps(summary)
  if (a.json) fs.writeFileSync(a.json, text + '\n')
  process.stdout.write(text + '\n')
  return passed ? 0 : 1
}

process.exitCode = main(process.argv.slice(2))
