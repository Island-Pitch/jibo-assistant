#!/usr/bin/env bash
# Fail if a secret or a private detail is about to be published. Run before every push: scripts/check-private.sh
# Your own strings (host names, network names, people, ids) go one per line in .private-deny, which git ignores.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
fail=0
scan() { local hits; hits=$(git grep --untracked -InE "$@" -- . ':!scripts/check-private.sh' ':!LICENSE') && { echo "LEAK:"; echo "$hits" | cut -c1-200; fail=1; }; }
scan -e 'BEGIN [A-Z ]*PRIVATE KEY' -e '(ghp|gho|github_pat)_[A-Za-z0-9_]{20,}' -e 'sk-[A-Za-z0-9_-]{20,}' -e 'AKIA[A-Z0-9]{16}'
scan -e '(^|[^0-9.])(192\.168|172\.(1[6-9]|2[0-9]|3[01])|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7]))\.[0-9]+' -e '\.ts\.net' -e '/Users/[a-z]'
if [ -f .private-deny ]; then
  hits=$(grep -v '^$' .private-deny | git grep --untracked -InFi -f - -- .) && { echo "LEAK (.private-deny):"; echo "$hits" | cut -c1-200; fail=1; }
else echo "note: no .private-deny, only generic checks ran"; fi
[ $fail = 0 ] && echo "nothing private found"
exit $fail
