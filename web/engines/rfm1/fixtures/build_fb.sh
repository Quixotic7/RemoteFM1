#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-only
# fb_cart.c (the wide-screen test cart, "fb1") built as a module without a manifest (fb_cart.wasm, committed:
# engines/rfm1/fb-test.mjs adds one per case). With OUT=<file>.rfm1 it also writes an .rfm1 with "wants": ["fb1"] and the
# test sizes in "screens" (what web/site/tools/fb-e2e.mjs loads; never committed). A test fixture only: not in the catalog.
#   web/engines/rfm1/fixtures/build_fb.sh [OUT.rfm1]          (emcc from ~/emsdk when it isn't on PATH)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
command -v emcc >/dev/null || source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1
emcc -O2 "$HERE/fb_cart.c" -o "$HERE/fb_cart.wasm" --no-entry -sSTANDALONE_WASM -sINITIAL_MEMORY=2MB -sALLOW_MEMORY_GROWTH=0 \
     -sSTACK_SIZE=65536 -sERROR_ON_UNDEFINED_SYMBOLS=0
if [ $# -ge 1 ]; then
node -e '
const fs = require("fs"), [wasm, out] = process.argv.slice(1);
const leb = (v) => { const o = []; do { let c = v & 0x7f; v = Math.floor(v / 128); if (v) c |= 0x80; o.push(c); } while (v); return o; };
const m = { rfm1: 1, abi: 6, id: "fbtest", name: "Wide Screen Test", version: "1.0", license: "GPL-3.0-only",
  source_url: "https://github.com/Quixotic7/RemoteFM1@0000000000000000000000000000000000000000", authors: ["RemoteFM1 tests"],
  virtual: true, wants: ["fb1"], screens: [[480, 272], [400, 240], [320, 240], [240, 240]] };
const nm = Buffer.from("rfm1"), js = Buffer.from(JSON.stringify(m)), body = [...leb(nm.length), ...nm, ...js];
fs.writeFileSync(out, Buffer.concat([fs.readFileSync(wasm), Buffer.from([0, ...leb(body.length), ...body])]));
' "$HERE/fb_cart.wasm" "$1"
echo "build_fb: $1"
fi
echo "build_fb: $HERE/fb_cart.wasm"
