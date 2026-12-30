#!/usr/bin/env python3
"""Clean-room bookkeeping of the rewrite (references/cleanroom.md).

  python3 -I cleanroom.py init     [--project DIR]
  python3 -I cleanroom.py lint     FILE... [--project DIR] [--json OUT]
  python3 -I cleanroom.py pack     --wave NAME --out DIR [INPUT...] [--skill-file PATH]... [--kit cpp|rust]
                                   [--add] [--note TEXT] [--project DIR]
  python3 -I cleanroom.py record   --wave NAME --event KIND [--note TEXT] [FILE...] [--project DIR]
  python3 -I cleanroom.py coverage [--index FILE] [--json OUT] [--project DIR]
  python3 -I cleanroom.py verify   [--project DIR]

Two kinds of agent work on a clean-room rewrite: analysts, who read the decompilation and write behaviour
specs in their own words, and implementers, who write the rewrite from those specs, the format docs and the
oracle's traces without ever seeing code derived from the original. This script keeps the two apart and
keeps the record. Settings: decomp.json "rewrite.cleanroom" (dir, specs, log, tree, forbidden, reference, ...;
defaults in references/cleanroom.md).
  init      creates <dir>/specs, <dir>/questions, <dir>/README.md and the log <dir>/log.jsonl with an "init"
            entry (the forbidden areas and the reference folders at that time; binaries added to decomp.json
            later add their folders to the forbidden areas, which pack and record read each time). Exit 1 if
            the log exists.
  lint      checks spec files for copied code: Ghidra names (FUN_..., iVar1, param_1), fenced code blocks
            tagged as C, C++, Rust or assembly, untagged blocks or loose text with >= spec_code_lines code-like
            lines, and runs of tokens shared with the reference code (raw token 12-grams, winnowed; a file with
            >= spec_overlap shared fingerprints fails). Also reports, without failing, the quoted strings
            ("...", `...`) of >= min_string characters that are string literals of the reference: their total
            counts against the release gate's string_bytes, so texts the game shows belong in the user's
            files, read at run time (references/cleanroom.md section 5). Exit 0 clean, 1 findings.
  pack      builds an implementer's workspace: copies every INPUT (files, or folders recursively) to
            DIR/<project-relative path>, with INPUTS.json (paths, SHA-256, sizes) and RULES.md. Refused, with
            nothing copied, when an input lies outside the project or in a forbidden area (by its path or its
            real path), or a .md/.txt input fails lint. --skill-file PATH (a file or folder of this skill,
            relative to the skill's folder, e.g. references/cpp.md) copies this skill's own guides and scripts
            to DIR/skill/<PATH>, unlinted (they hold no game material); --kit cpp|rust adds the standard set
            for implementers (the language guide, toolchains.md, harness.md, the build, run, compare and
            release-check scripts, harness_core.h). --add packs into an existing workspace (one with
            INPUTS.json): new files are added, same paths replaced, INPUTS.json merged. Every pack, and every
            refusal, is a log entry.
  record    appends another event to the log (question, answer, handoff, review, gate ...), with the SHA-256
            of each FILE; the same checks as pack apply to the files.
  coverage  the spec-to-scenario map (step 7's gate): reads the tables of <specs>/INDEX.md (or --index) that
            have a "Spec..." and a "Scenario..." column; every spec file (*.md under <specs> but INDEX.md and
            README.md) must be named in a row whose scenarios exist in rewrite.scenarios and are recorded in
            the oracle's traces (rewrite.oracle.traces). A scenario cell lists names (01_title, 02_intro.txt;
            commas or spaces); "none: <reason>" waives a spec with a written reason. Exit 0 covered, 1 gaps,
            2 no index.
  verify    checks the log: every line JSON, "seq" consecutive, "prev" the SHA-256 of the previous line.
            Prints entries, head (the SHA-256 of the last line: the chain cannot protect the last line, git
            does), events and waves. Exit 0 intact, 1 broken, 2 no log.
Log lines are compact JSON: seq, recorded (UTC; SOURCE_DATE_EPOCH when set), event, ..., prev. Keep the log
in git: it is the evidence of the process. Prints a JSON summary. Exit 2 on bad input.
Python standard library only.
"""
import json
import os
import posixpath
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import rwlib  # noqa: E402
import cleanlib as C  # noqa: E402

PROG = 'cleanroom'
FENCE_RE = re.compile(r'^(```+|~~~+)[ \t]*([^ \t`~]*)')
# a line of code: ends in ";" after an assignment, a call (name directly followed by "("), ->, ::, ++ or an index;
# a lone brace; ends in "{"; starts like a statement ("if (", "for (", "return ...;", "else {"). Prose that merely
# ends in ";" or starts with "if"/"else" does not count.
CODE_LINE_RE = re.compile(r'(?:=|\w\(|->|::|\+\+|\[)[^\n]*;$|^[{}][ \t]*;?$|\{$|^(?:if|for|while|switch)[ \t]*\(|'
                          r'^(?:return|else)\b[^\n]*[;{]$', re.ASCII)
QUOTE_RE = re.compile('"([^"\n]+)"|\u201c([^\u201d\n]+)\u201d|`([^`\n]+)`')
CODE_LANGS = frozenset(['c', 'h', 'cpp', 'c++', 'cc', 'cxx', 'hpp', 'rust', 'rs', 'asm', 'nasm', 'masm', 'x86', 's',
                        'pseudocode', 'pseudo', 'ghidra', 'decompiled'])
EVENT_RE = re.compile(r'^[a-z][a-z0-9_-]*$')
LINT_EXTS = ('.md', '.markdown', '.txt')
SKIP_SKILL = ('__pycache__', '.pyc', '.DS_Store')
KIT_COMMON = ['references/toolchains.md', 'references/harness.md', 'scripts/rwlib.py', 'scripts/wintools.py',
              'scripts/run_scenario.py', 'scripts/compare_traces.py', 'scripts/run_wine.py', 'scripts/play.sh',
              'scripts/build_libs.py', 'scripts/check_deps.sh', 'scripts/release_check.py', 'scripts/cleanlib.py',
              'scripts/harness/harness_core.h', 'scripts/harness/keysend.cpp', 'scripts/capi']
KITS = {'cpp': ['references/cpp.md'] + KIT_COMMON + ['scripts/cpp_build.py', 'scripts/msvc.sh', 'scripts/msvc_compat'],
        'rust': ['references/rust.md'] + KIT_COMMON + ['scripts/rust_build.sh', 'scripts/rust_gnu', 'scripts/rust/template']}

README = """# Clean-room record

This folder holds the clean-room process of the rewrite (see the clean-room-game-rewrite skill,
references/cleanroom.md).

- `specs/`: behaviour specs written by analysts, in their own words. No code from the decompilation or the
  analysts' tools (format readers, the probe). Run `cleanroom.py lint` on every spec before it is handed over.
- `questions/`: implementers' written questions and the analysts' written answers.
- `log.jsonl`: every hand-over (`cleanroom.py pack` / `record`), hash-chained. Do not edit it.

Implementers never open the decompiled code, the Ghidra projects, the analysts' tools (format readers, the
probe) or the names maps, and never disassemble or dump the original executable. They work from their workspace
(made by `pack`), the traces of the oracle and the game's own data files, and write their own design; the
rewrite program itself may read the user's executable at run time where a spec says so.
"""

RULES = """# Rules for this workspace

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
"""


class InputError(Exception):
    pass


def relp(project, p):
    """(project-relative path or None, display path)."""
    r = C.rel(project, p)
    return r, (r if r is not None else p)


def lint_text(text, corpus, th):
    """-> [(line, rule, detail)]"""
    out = []
    lines = text.split('\n')
    for n, line in enumerate(lines, 1):
        m = C.GHIDRA_RE.search(line)
        if m:
            out.append((n, 'ghidra', 'Ghidra name %s' % m.group(0)))
    fence = None   # (mark, lang, start, code lines)
    loose = []

    def close(f):
        mark, lang, start, code = f
        if lang in CODE_LANGS:
            out.append((start, 'code-block', 'fenced %s block' % lang))
        elif lang not in ('json', 'text', 'txt') and code >= th['spec_code_lines']:
            out.append((start, 'code-block', 'block with %d code-like lines' % code))

    for n, line in enumerate(lines, 1):
        s = line.strip(C.WS)
        if fence is None:
            m = FENCE_RE.match(s)
            if m:
                fence = [m.group(1), m.group(2).lower(), n, 0]
                continue
            if CODE_LINE_RE.search(s):
                loose.append(n)
        else:
            if s.startswith(fence[0]) and s.strip('`~') == '':
                close(fence)
                fence = None
                continue
            if CODE_LINE_RE.search(s):
                fence[3] += 1
    if fence is not None:
        close(fence)
    if len(loose) >= th['spec_code_lines']:
        out.append((loose[0], 'code-lines', '%d code-like lines outside code blocks (lines %s)' %
                    (len(loose), ', '.join(str(x) for x in loose[:10]))))
    if corpus is not None:
        fp = C.file_fingerprints(text, raw=True)
        hits = sorted({ln for ln, h in fp['raw'] if h in corpus.raw})
        n_hits = sum(1 for _, h in fp['raw'] if h in corpus.raw)
        if n_hits >= th['spec_overlap']:
            out.append((hits[0], 'overlap', '%d fingerprints shared with the reference code (lines %s)' %
                        (n_hits, ', '.join(str(x) for x in hits[:10]))))
    out.sort(key=lambda x: (x[0], x[1], x[2]))
    return out


def quoted_shared(text, corpus, th):
    """-> [(line, string)]: quoted strings of >= min_string characters that are string literals of the reference."""
    out, seen = [], set()
    for n, line in enumerate(text.split('\n'), 1):
        for m in QUOTE_RE.finditer(line):
            v = m.group(1) or m.group(2) or m.group(3)
            if len(v) >= th['min_string'] and v in corpus.strings and v not in seen:
                seen.add(v)
                out.append((n, v))
    return out


class Linter:
    def __init__(self, project, s):
        self.project, self.s = project, s
        self.corpus = None

    def lint(self, path):
        if self.corpus is None:
            self.corpus = C.Corpus(self.project, self.s['reference'], self.s['reference_exclude'], raw=True)
        return lint_text(C.read_text(path), self.corpus, self.s['thresholds'])

    def quoted(self, path):
        return quoted_shared(C.read_text(path), self.corpus, self.s['thresholds'])


def check_inputs(project, s, paths, linter):
    """-> (files [(rel, abs)], refused [{path, reason}]); folders are expanded."""
    files, refused = [], []
    for p in paths:
        r, shown = relp(project, p)
        if not os.path.exists(p):
            raise InputError('%s: no such file or folder' % shown)
        if r is None:
            refused.append({'path': '<outside>/' + os.path.basename(os.path.abspath(p)), 'reason': 'outside the project'})
            continue
        if os.path.isdir(p) and not os.path.islink(p):
            members = C.walk(project, r)
        else:
            members = [r]
        for m in members:
            a = os.path.join(project, m)
            hit = C.glob_match(m, s['forbidden'])
            real = C.rel(project, os.path.realpath(a))
            if not hit and real is not None:
                hit = C.glob_match(real, s['forbidden'])
            if hit:
                refused.append({'path': m, 'reason': 'forbidden area %s' % hit})
                continue
            if real is None:
                refused.append({'path': m, 'reason': 'its real path is outside the project'})
                continue
            if m.lower().endswith(LINT_EXTS):
                found = linter.lint(a)
                if found:
                    refused.append({'path': m, 'reason': 'lint: ' + '; '.join(
                        'line %d %s: %s' % f for f in found[:5])})
                    continue
            files.append((m, a))
    seen, uniq = set(), []
    for m, a in files:
        if m not in seen:
            seen.add(m)
            uniq.append((m, a))
    return uniq, refused


def entry_inputs(files):
    return [{'path': m, 'sha256': rwlib.sha256_file(a), 'bytes': os.path.getsize(a)} for m, a in files]


def skill_members(project, s, paths):
    """-> [(skill-relative path, absolute)] of this skill's own files; InputError for anything else."""
    out, seen = [], set()
    for p in paths:
        r = posixpath.normpath(p.replace('\\', '/')).strip('/')
        a = os.path.join(SKILL, *r.split('/'))
        if r.startswith('..') or os.path.isabs(p) or not os.path.exists(a):
            raise InputError('--skill-file %s: not a file or folder of this skill (paths like references/cpp.md)' % p)
        real = os.path.realpath(a)
        if os.path.relpath(real, os.path.realpath(SKILL)).startswith('..'):
            raise InputError('--skill-file %s: its real path is outside the skill' % p)
        if os.path.isdir(a):
            members = []
            for d, dirs, files in os.walk(a):
                dirs[:] = sorted(x for x in dirs if x not in SKIP_SKILL and not os.path.islink(os.path.join(d, x)))
                for f in sorted(files):
                    if f.endswith(SKIP_SKILL) or os.path.islink(os.path.join(d, f)):
                        continue
                    members.append(os.path.relpath(os.path.join(d, f), SKILL).replace(os.sep, '/'))
        else:
            members = [r]
        for m in members:
            ma = os.path.join(SKILL, *m.split('/'))
            pr = C.rel(project, os.path.realpath(ma))
            if pr is not None and C.glob_match(pr, s['forbidden']):
                raise InputError('--skill-file %s: lies in a forbidden area of the project' % m)
            if m not in seen:
                seen.add(m)
                out.append((m, ma))
    return out


def merge_entries(old, new):
    by = {x['path']: x for x in old}
    order = [x['path'] for x in old]
    for x in new:
        if x['path'] not in by:
            order.append(x['path'])
        by[x['path']] = x
    return [by[p] for p in order]


def cmd_init(project, s, a):
    log = os.path.join(project, s['log'])
    if os.path.exists(log):
        sys.stderr.write('%s: error: %s exists: the clean room is already initialised\n' % (PROG, s['log']))
        return 1
    created = []
    for d in (s['dir'], s['specs'], s['dir'] + '/questions'):
        if not os.path.isdir(os.path.join(project, d)):
            os.makedirs(os.path.join(project, d))
            created.append(d + '/')
    readme = os.path.join(project, s['dir'], 'README.md')
    if not os.path.exists(readme):
        with open(readme, 'w', encoding='utf-8') as f:
            f.write(README)
        created.append(s['dir'] + '/README.md')
    os.makedirs(os.path.dirname(log) or '.', exist_ok=True)
    C.append_log(log, {'event': 'init', 'tree': s['tree'], 'forbidden': s['forbidden'], 'reference': s['reference']})
    created.append(s['log'])
    sys.stdout.write(rwlib.dumps({'log': s['log'], 'created': created}) + '\n')
    return 0


def cmd_lint(project, s, a):
    if not a['files']:
        raise InputError('lint needs at least one FILE')
    for p in a['files']:
        if not os.path.isfile(p):
            raise InputError('%s: not a file' % p)
    linter = Linter(project, s)
    findings, quoted = [], {}
    for p in a['files']:
        shown = relp(project, p)[1]
        for line, rule, detail in linter.lint(p):
            findings.append({'file': shown, 'line': line, 'rule': rule, 'detail': detail})
            sys.stderr.write('%s:%d: %s: %s\n' % (shown, line, rule, detail))
        for line, v in linter.quoted(p):
            if v not in quoted:
                quoted[v] = (shown, line)
    qb = sum(len(v.encode('utf-8')) for v in quoted)
    budget = s['thresholds']['string_bytes']
    if qb > budget:
        sys.stderr.write('%s: note: %d bytes of quoted strings are string literals of the reference (the release '
                         'gate allows %d in the tree): texts the game shows are read from the user\'s files at run '
                         'time (references/cleanroom.md section 5)\n' % (PROG, qb, budget))
    summary = {'files': len(a['files']), 'clean': not findings, 'findings': findings,
               'reference_files': len(linter.corpus.files),
               'quoted_strings': {'shared': len(quoted), 'bytes': qb, 'release_budget': budget,
                                  'examples': [{'file': f, 'line': ln, 'text': v[:60]} for v, (f, ln) in
                                               sorted(quoted.items(), key=lambda x: (x[1][0], x[1][1], x[0]))[:20]]}}
    text = rwlib.dumps(summary)
    if a['json']:
        with open(a['json'], 'w', encoding='utf-8') as f:
            f.write(text + '\n')
    sys.stdout.write(text + '\n')
    return 0 if not findings else 1


def need_log(project, s):
    if not os.path.exists(os.path.join(project, s['log'])):
        raise InputError('no clean-room log %s: run cleanroom.py init first' % s['log'])


def refuse(project, s, a, event, refused):
    C.append_log(os.path.join(project, s['log']), {'event': 'refused', 'for': event, 'wave': a['wave'],
                                                   'note': a['note'], 'refused': refused})
    for r in refused:
        sys.stderr.write('%s: refused %s: %s\n' % (PROG, r['path'], r['reason']))
    sys.stdout.write(rwlib.dumps({'event': event, 'wave': a['wave'], 'refused': refused}) + '\n')
    return 1


def cmd_pack(project, s, a):
    need_log(project, s)
    if a['kit'] is not None and a['kit'] not in KITS:
        raise InputError('--kit: one of %s' % ', '.join(sorted(KITS)))
    skill_paths = (KITS[a['kit']] if a['kit'] else []) + a['skill_file']
    if not a['inputs'] and not skill_paths:
        raise InputError('pack needs at least one INPUT, --skill-file or --kit')
    out = a['out']
    prev = None
    if os.path.exists(out) and (not os.path.isdir(out) or os.listdir(out)):
        if not a['add']:
            raise InputError('%s exists and is not an empty folder (--add packs into an existing workspace)' % out)
        try:
            with open(os.path.join(out, 'INPUTS.json'), encoding='utf-8') as f:
                prev = json.load(f)
        except (OSError, ValueError):
            raise InputError('%s: --add needs a workspace made by pack (its INPUTS.json)' % out)
    out_rel, out_shown = relp(project, out)
    if out_rel is not None and C.glob_match(out_rel, s['forbidden']):
        raise InputError('%s is inside a forbidden area' % out_shown)
    skill = skill_members(project, s, skill_paths)
    files, refused = check_inputs(project, s, a['inputs'], Linter(project, s))
    if refused:
        return refuse(project, s, a, 'pack', refused)
    for m, src in files:
        dst = os.path.join(out, m)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(src, dst)
    for m, src in skill:
        dst = os.path.join(out, 'skill', *m.split('/'))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(src, dst)
        shutil.copymode(src, dst)
    inputs = entry_inputs(files)
    skill_files = entry_inputs(skill)
    listing = {'wave': a['wave'], 'note': a['note'], 'inputs': inputs}
    if prev is not None:
        listing = {'wave': a['wave'], 'note': a['note'] or prev.get('note', ''),
                   'inputs': merge_entries(prev.get('inputs') or [], inputs)}
        skill_files_all = merge_entries(prev.get('skill_files') or [], skill_files)
    else:
        skill_files_all = skill_files
    if skill_files_all:
        listing['skill_files'] = skill_files_all
    with open(os.path.join(out, 'INPUTS.json'), 'w', encoding='utf-8') as f:
        f.write(rwlib.dumps(listing) + '\n')
    with open(os.path.join(out, 'RULES.md'), 'w', encoding='utf-8') as f:
        f.write(RULES)
    entry = {'event': 'pack', 'wave': a['wave'], 'note': a['note'],
             'out': out_rel if out_rel is not None else '<outside>/' + os.path.basename(os.path.abspath(out)),
             'inputs': inputs}
    if skill_files:
        entry['skill_files'] = skill_files
    if prev is not None:
        entry['added'] = True
    e = C.append_log(os.path.join(project, s['log']), entry)
    summary = {'event': 'pack', 'seq': e['seq'], 'wave': a['wave'], 'out': e['out'],
               'files': len(inputs), 'bytes': sum(x['bytes'] for x in inputs)}
    if skill_files:
        summary['skill_files'] = len(skill_files)
    if prev is not None:
        summary['added'] = True
    sys.stdout.write(rwlib.dumps(summary) + '\n')
    return 0


def cmd_record(project, s, a):
    need_log(project, s)
    if not EVENT_RE.match(a['event']) or a['event'] in ('init', 'pack', 'refused'):
        raise InputError('--event: a lower-case word other than init, pack and refused, e.g. question, answer')
    files, refused = check_inputs(project, s, a['files'], Linter(project, s)) if a['files'] else ([], [])
    if refused:
        return refuse(project, s, a, a['event'], refused)
    inputs = entry_inputs(files)
    e = C.append_log(os.path.join(project, s['log']), {'event': a['event'], 'wave': a['wave'], 'note': a['note'],
                                                       'inputs': inputs})
    sys.stdout.write(rwlib.dumps({'event': a['event'], 'seq': e['seq'], 'wave': a['wave'], 'files': len(inputs)}) +
                     '\n')
    return 0


def table_cells(line):
    t = line.strip(C.WS)
    if t.startswith('|'):
        t = t[1:]
    if t.endswith('|'):
        t = t[:-1]
    return [c.strip(C.WS) for c in t.split('|')]


SEP_RE = re.compile(r'^\|?[ \t]*:?-{3,}')
SPEC_REF_RE = re.compile(r'[A-Za-z0-9_./-]+\.md')
SCEN_RE = re.compile(r'^[A-Za-z0-9_.-]+$')


def cmd_coverage(project, s, a):
    _, rw = rwlib.load_config(project)
    specs = s['specs'].strip('/')
    index = a['index'] or specs + '/INDEX.md'
    index_abs = index if os.path.isabs(index) else os.path.join(project, index)
    index_rel = relp(project, index_abs)[1]
    if not os.path.isfile(index_abs):
        raise InputError('%s: no index (a table with a Spec and a Scenarios column, references/cleanroom.md '
                         'section 2)' % index_rel)
    scen_dir = rw.get('scenarios', 'rewrite/harness/scenarios')
    traces = rwlib.get(rw, 'oracle.traces') or posixpath.join(posixpath.dirname(scen_dir.rstrip('/')), 'oracle')
    spec_files = [m[len(specs) + 1:] for m in C.walk(project, specs) if m.lower().endswith('.md') and
                  posixpath.basename(m).lower() not in ('index.md', 'readme.md')] \
        if os.path.isdir(os.path.join(project, specs)) else []
    base = C.rel(project, os.path.dirname(os.path.abspath(index_abs)))
    rows = {}
    unknown_specs, tables = [], 0
    lines = C.read_text(index_abs).split('\n')
    i = 0
    while i < len(lines):
        line = lines[i].strip(C.WS)
        cols = [c.lower().strip('*` ') for c in table_cells(line)] if line.startswith('|') else []
        sc = next((k for k, c in enumerate(cols) if c.startswith('spec')), None)
        nc = next((k for k, c in enumerate(cols) if c.startswith('scenario')), None)
        if sc is None or nc is None or i + 1 >= len(lines) or not SEP_RE.match(lines[i + 1].strip(C.WS)):
            i += 1
            continue
        tables += 1
        i += 2
        while i < len(lines) and lines[i].strip(C.WS).startswith('|'):
            cells = table_cells(lines[i])
            i += 1
            if len(cells) <= max(sc, nc):
                continue
            refs = []
            for r in SPEC_REF_RE.findall(cells[sc]):
                full = posixpath.normpath(posixpath.join(base or '', r)) if base is not None else r
                if full.startswith(specs + '/') and full[len(specs) + 1:] in spec_files:
                    if full[len(specs) + 1:] not in refs:
                        refs.append(full[len(specs) + 1:])
                elif r not in unknown_specs:
                    unknown_specs.append(r)
            cell = cells[nc]
            waived = cell.lower().startswith('none')
            names = []
            if not waived:
                for tok in re.split(r'[,;\s]+', cell):
                    tok = tok.strip('`*[]()')
                    if tok.endswith('.txt'):
                        tok = tok[:-4]
                    if tok and tok not in ('-', '\u2014') and SCEN_RE.match(tok) and tok not in names:
                        names.append(tok)
            for r in refs:
                e = rows.setdefault(r, {'scenarios': [], 'waived': None})
                e['scenarios'] += [n for n in names if n not in e['scenarios']]
                if waived and e['waived'] is None:
                    e['waived'] = cell
    if not tables:
        raise InputError('%s: no table with a Spec and a Scenarios column' % index_rel)
    scen_abs = rwlib.project_path(project, scen_dir)
    tr_abs = rwlib.project_path(project, traces)
    known = sorted(f[:-4] for f in os.listdir(scen_abs) if f.endswith('.txt')) if os.path.isdir(scen_abs) else []
    used, unknown_scen, not_recorded, waived, no_scen, covered = [], [], [], [], [], 0
    for sp in spec_files:
        e = rows.get(sp)
        if e is None:
            continue
        good = 0
        for n in e['scenarios']:
            if n not in known:
                unknown_scen.append({'spec': sp, 'scenario': n})
                continue
            if n not in used:
                used.append(n)
            if not os.path.isfile(os.path.join(tr_abs, n + '.trace')):
                if n not in not_recorded:
                    not_recorded.append(n)
                continue
            good += 1
        if good:
            covered += 1
        elif e['waived'] is not None and not e['scenarios']:
            waived.append({'spec': sp, 'reason': e['waived']})
        elif not e['scenarios']:
            no_scen.append(sp)
    not_in_index = [sp for sp in spec_files if sp not in rows]
    ok = not (not_in_index or no_scen or unknown_specs or unknown_scen or not_recorded)
    for sp in not_in_index:
        sys.stderr.write('%s: %s: not in the index\n' % (PROG, sp))
    for sp in no_scen:
        sys.stderr.write('%s: %s: no scenario\n' % (PROG, sp))
    for r in unknown_specs:
        sys.stderr.write('%s: %s: named in the index, but no such spec under %s\n' % (PROG, r, specs))
    for x in unknown_scen:
        sys.stderr.write('%s: %s: unknown scenario %s\n' % (PROG, x['spec'], x['scenario']))
    for n in not_recorded:
        sys.stderr.write('%s: scenario %s: no oracle trace (record_oracle.py)\n' % (PROG, n))
    summary = {'index': index_rel, 'scenarios_dir': scen_dir, 'traces_dir': traces, 'specs': len(spec_files),
               'covered': covered, 'waived': waived, 'not_in_index': not_in_index, 'no_scenario': no_scen,
               'unknown_specs': unknown_specs, 'unknown_scenarios': unknown_scen, 'not_recorded': not_recorded,
               'unused_scenarios': [n for n in known if n not in used], 'ok': ok}
    text = rwlib.dumps(summary)
    if a['json']:
        with open(a['json'], 'w', encoding='utf-8') as f:
            f.write(text + '\n')
    sys.stdout.write(text + '\n')
    return 0 if ok else 1


def cmd_verify(project, s, a):
    path = os.path.join(project, s['log'])
    v = C.verify_log(path)
    v['log'] = s['log']
    for p in v['problems']:
        sys.stderr.write('%s: %s\n' % (s['log'], p))
    sys.stdout.write(rwlib.dumps(v) + '\n')
    if not os.path.exists(path):
        return 2
    return 0 if v['ok'] else 1


COMMANDS = {
    'init': (cmd_init, [], []),
    'lint': (cmd_lint, [('--json', 'str', None)], [('files', '*')]),
    'pack': (cmd_pack, [('--wave', 'str', rwlib.REQUIRED), ('--out', 'str', rwlib.REQUIRED), ('--note', 'str', ''),
                        ('--skill-file', 'list', None), ('--kit', 'str', None), ('--add', 'flag', False)],
             [('inputs', '*')]),
    'record': (cmd_record, [('--wave', 'str', rwlib.REQUIRED), ('--event', 'str', rwlib.REQUIRED),
                            ('--note', 'str', '')], [('files', '*')]),
    'coverage': (cmd_coverage, [('--index', 'str', None), ('--json', 'str', None)], []),
    'verify': (cmd_verify, [], []),
}


def main(argv):
    if not argv or argv[0] in ('-h', '--help'):
        if argv:
            sys.stdout.write(__doc__.strip() + '\n')
            return 0
        sys.stderr.write('%s: error: missing command (%s)\n' % (PROG, ', '.join(COMMANDS)))
        return 2
    cmd = argv[0]
    if cmd not in COMMANDS:
        sys.stderr.write('%s: error: unknown command %s (%s)\n' % (PROG, cmd, ', '.join(COMMANDS)))
        return 2
    fn, opts, pos = COMMANDS[cmd]
    a = rwlib.parse_args(PROG, __doc__, argv[1:], [('--project', 'str', '.')] + opts, pos)
    project = os.path.abspath(a['project'])
    try:
        s = C.settings(project)
        return fn(project, s, a)
    except (InputError, ValueError) as e:
        sys.stderr.write('%s: error: %s\n' % (PROG, e))
        return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
