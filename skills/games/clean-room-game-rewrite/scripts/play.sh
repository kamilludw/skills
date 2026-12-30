#!/bin/sh
# Play a Windows build (the rewrite, or the original for comparison) under Wine on macOS or Linux.
#
# Usage: play.sh [--prefix DIR] [--tries N] [--quick S] EXE [ARG...]
#   e.g.  play.sh --prefix ~/Games/rewrite-prefix ../play/game_clean.exe
#         play.sh ../play/game_clean.exe -savedir 'Z:\Users\me\Games\rewrite-saves\'
# Runs EXE from its own folder with WINEDEBUG=-all and MVK_CONFIG_LOG_LEVEL=0 (with Wine's and MoltenVK's
# logging on, one rewrite started without sound). Saves: under Wine a game keeps its settings and saves in
# the prefix's user folders (Documents, AppData), the same folders for the original and the rewrite in one
# prefix. Keep them apart with the game's own save-folder option (an ARG, as the scenarios do) or with
# --prefix DIR, a Wine prefix of its own (created on first use).
# Start-up retries: under Rosetta, Wine's 32-to-64-bit switch sometimes fails at once ("Unhandled page fault
# ... inside wow64cpu.dll"); a run that ends with an error within --quick seconds (default 20) is started
# again, up to --tries times (default 3). Between tries `wineserver -k` runs only for a --prefix of its own.
# If `wine --version` fails ("rosetta error: Attachment of code signature supplement failed"), see
# references/toolchains.md "Wine under Rosetta".
# Env: WINE, WINESERVER (default: wine and wineserver from PATH). Exit code: the game's.
set -u
tries=3 quick=20 prefix=
while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) prefix="$2"; shift 2 ;;
    --tries) tries="$2"; shift 2 ;;
    --quick) quick="$2"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) break ;;
  esac
done
[ $# -ge 1 ] || { sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
exe="$1"; shift
[ -f "$exe" ] || { echo "play.sh: $exe: no such file" >&2; exit 2; }
WINE="${WINE:-wine}" WINESERVER="${WINESERVER:-wineserver}"
"$WINE" --version >/dev/null 2>&1 || { echo "play.sh: '$WINE --version' fails: Wine does not start (references/toolchains.md)" >&2; exit 2; }
if [ -n "$prefix" ]; then
  mkdir -p "$prefix" && prefix="$(cd "$prefix" && pwd)" && export WINEPREFIX="$prefix"
fi
export WINEDEBUG="${WINEDEBUG:--all}" MVK_CONFIG_LOG_LEVEL="${MVK_CONFIG_LOG_LEVEL:-0}"
cd "$(dirname "$exe")" || exit 2
name="$(basename "$exe")"
try=1
while :; do
  start=$(date +%s)
  "$WINE" "$name" "$@"
  status=$?
  [ $status -eq 0 ] && exit 0
  [ $(( $(date +%s) - start )) -ge "$quick" ] && exit $status
  [ "$try" -ge "$tries" ] && exit $status
  try=$((try + 1))
  echo "play.sh: the game stopped at start-up (exit $status); starting it again ($try of $tries)" >&2
  [ -n "$prefix" ] && "$WINESERVER" -k 2>/dev/null
done
