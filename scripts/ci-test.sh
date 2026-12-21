#!/usr/bin/env bash
set -eu
case "$1" in
  full) script="test" ;;
  discovery) script=test:discovery ;;
  *) exit 2 ;;
esac

dir=$(mktemp -d "${RUNNER_TEMP:?}/ci-test.XXXXXXXX")
log="$dir/$1.log"
marker=$(openssl rand -hex 24)
printf '::stop-commands::%s\n' "$marker"

# Keep the test exit status even if a downstream logger also fails.
set +e
env -i HOME="$HOME" PATH="$PATH" CI=true pnpm "$script" --reporter=verbose 2>&1 |
  node scripts/redact-test-log.mjs |
  tee "$log"
codes=("${PIPESTATUS[@]}")
set -e
printf '::%s::\n' "$marker"

if (( codes[1] || codes[2] )); then
  echo 'Log capture failed. No artifact will be uploaded.' >&2
  exit "$(( codes[0] ? codes[0] : 1 ))"
fi
if (( codes[0] )); then
  printf 'log=%s\n' "$log" >> "$GITHUB_OUTPUT" || echo 'Cannot register failure log.' >&2
else
  rm "$log"
  rmdir "$dir"
fi
exit "${codes[0]}"
