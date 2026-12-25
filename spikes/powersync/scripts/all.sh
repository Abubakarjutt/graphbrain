#!/bin/sh
cd "$(dirname "$0")/.."
run() { node scripts/prove.mjs "$1" "$2"; }
for v in auto OPFSCoopSyncVFS IDBBatchAtomicVFS; do run electron $v; done
for b in chromium chrome firefox webkit; do for v in auto OPFSCoopSyncVFS; do run $b $v; done; done
for b in firefox webkit; do run $b IDBBatchAtomicVFS; done
