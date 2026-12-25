#!/bin/sh
# Runs everything and saves the output in results/. Exits non-zero if any run fails.
cd "$(dirname "$0")/.." || exit 1
mkdir -p results
failed=0
run() { node "$@" || failed=1; }

matrix() {
  for v in auto OPFSCoopSyncVFS IDBBatchAtomicVFS; do run scripts/prove.mjs electron $v; done
  for b in chromium chrome firefox webkit; do
    for v in auto OPFSCoopSyncVFS default; do run scripts/prove.mjs $b $v; done
  done
  for b in firefox webkit; do run scripts/prove.mjs $b IDBBatchAtomicVFS; done
  # Control: storage that cannot survive a restart must be caught.
  run scripts/prove.mjs chromium InMemoryVFS
  # The known Safari bug shows up on reload.
  export RELOADS=100
  for v in auto OPFSCoopSyncVFS; do run scripts/prove.mjs webkit $v; done
  unset RELOADS
  run scripts/install-chrome.mjs
  # Offline text merging with Yjs.
  run scripts/converge.mjs chromium chromium
  run scripts/converge.mjs chromium webkit
  if [ $failed = 0 ]; then echo "ALL RUNS PASSED"; else echo "SOME RUNS FAILED"; fi
  return $failed
}

# A pipe to tee would hide the exit status, so pass it through a file.
status=$(mktemp)
{ matrix; echo $? > "$status"; } 2>&1 | tee results/all.log
code=$(cat "$status"); rm -f "$status"
exit "$code"
