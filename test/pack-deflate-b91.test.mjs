import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import zlib from 'node:zlib';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const packMod = require(path.join(ROOT, 'src', 'compiler', 'pack-deflate-b91.cjs'));

const {
  SAFE_B91_CHARS,
  encodeSafeBase91,
  PACK_DEFLATE_B91_DEC,
  packDeflateBase91Expr,
} = packMod;

function runDecoder(b91, len) {
  const fn = vm.runInNewContext(`(${PACK_DEFLATE_B91_DEC})`, { TextDecoder }, { timeout: 2000 });
  return fn(b91, len);
}

test('pack-deflate-b91 exports, SAFE_B91_CHARS, and zero forbidden runtime primitives', () => {
  assert.equal(SAFE_B91_CHARS.length, 91);
  assert.equal(new Set(SAFE_B91_CHARS).size, 91);
  for (const ch of SAFE_B91_CHARS) {
    const code = ch.charCodeAt(0);
    assert.ok(code >= 32 && code <= 126);
    assert.ok(!'"<>\\'.includes(ch));
  }
  assert.equal(typeof encodeSafeBase91, 'function');
  assert.equal(typeof PACK_DEFLATE_B91_DEC, 'string');
  assert.equal(typeof packDeflateBase91Expr, 'function');
  assert.equal(/\beval\b|\bFunction\b|\batob\b/.test(PACK_DEFLATE_B91_DEC), false);
  assert.equal(/fromCharCode/.test(PACK_DEFLATE_B91_DEC), false);
});

test('PACK_DEFLATE_B91_DEC roundtrips empty, stored, fixed, dynamic, and multilingual astral UTF-8 via TextDecoder', () => {
  const samples = [
    '',
    'a',
    '\uFEFFObsidian Prism — BOM preserved',
    'Obsidian Prism — 黑曜棱镜 · 日本語 · 한국어 · Türkçe · 😀🚀🧪',
    'html[data-ag-cs-style="1"]{color:#fff}'.repeat(80),
  ];

  for (const sample of samples) {
    const raw = Buffer.from(sample, 'utf8');
    const variants = [
      zlib.deflateRawSync(raw, { level: 0 }),
      zlib.deflateRawSync(raw, { level: 6, strategy: zlib.constants.Z_FIXED }),
      zlib.deflateRawSync(raw, { level: 9 }),
    ];
    for (const def of variants) {
      const b91 = encodeSafeBase91(def);
      assert.equal(runDecoder(b91, raw.length), sample);
    }
  }
});

test('PACK_DEFLATE_B91_DEC enforces q === u, valid Base91 chars, reserved symbols 286-287/30-31, backreference bounds, and strict UTF-8', () => {
  const sample = 'Hello 世界 🚀 '.repeat(50);
  const raw = Buffer.from(sample, 'utf8');
  const def = zlib.deflateRawSync(raw, { level: 9 });
  const b91 = encodeSafeBase91(def);

  // q !== u
  assert.throws(() => runDecoder(b91, raw.length + 1, true), /b91/);
  assert.throws(() => runDecoder(b91, raw.length - 1, true), /b91/);
  assert.throws(() => runDecoder(encodeSafeBase91(zlib.deflateRawSync(Buffer.alloc(0))), 1, true), /b91/);
  assert.throws(() => runDecoder('', 0, true), /b91/);
  assert.throws(() => runDecoder(b91, -1, true), /b91/);
  assert.throws(() => runDecoder(b91, 1.5, true), /b91/);
  assert.throws(() => runDecoder(b91, true, true), /b91/);
  assert.throws(() => runDecoder(b91, String(raw.length), true), /b91/);

  // Illegal characters
  for (const bad of ['"', '<', '>', '\\', '\x7f', '\u0100']) {
    assert.throws(() => runDecoder(b91 + bad, raw.length, true), /b91/);
  }

  // Malformed block type t=3 (bits: BFINAL=1, BTYPE=3 -> 0b111 = 0x07)
  assert.throws(() => runDecoder(encodeSafeBase91(Buffer.from([0x07])), 0, true), /b91/);

  // Reserved symbol 286 in fixed Huffman block:
  // BFINAL=1 (1), BTYPE=01 (10 -> LSB first: bit0=1,bit1=1,bit2=0 => 0b011)
  // Symbol 286 in fixed Huffman is 8-bit code 11000110 (MSB-first -> bit stream 1,1,0,0,0,1,1,0)
  // Bits LSB-first: 1,1,0 | 1,1,0,0,0,1,1,0 => byte0 = 0b00011_011 = 0x1b, byte1 = 0b00000_011 = 0x03? Wait:
  // Let's construct exact bit streams:
  const packBits = (bits) => {
    const out = Buffer.alloc(Math.ceil(bits.length / 8));
    for (let i = 0; i < bits.length; i++) {
      if (bits[i]) out[i >> 3] |= 1 << (i & 7);
    }
    return out;
  };
  const pushBitsMsb = (arr, val, width) => {
    for (let i = width - 1; i >= 0; i--) arr.push((val >> i) & 1);
  };

  // Fixed Huffman symbol 286 (code 198 = 0b11000110, 8 bits)
  {
    const bits = [1, 1, 0]; // BFINAL=1, BTYPE=1 (LSB-first: 1, 0)
    pushBitsMsb(bits, 0b11000110, 8);
    assert.throws(() => runDecoder(encodeSafeBase91(packBits(bits)), 10, true), /b91/);
  }
  // Fixed Huffman symbol 287 (code 199 = 0b11000111, 8 bits)
  {
    const bits = [1, 1, 0];
    pushBitsMsb(bits, 0b11000111, 8);
    assert.throws(() => runDecoder(encodeSafeBase91(packBits(bits)), 10, true), /b91/);
  }
  // Fixed Huffman valid literal 'A' (65 -> 0b00110000 + 65 = 0b01110001, 8 bits), then len 257 (code 0b0000001, 7 bits) + reserved dist 30 (0b11110, 5 bits)
  {
    const bits = [1, 1, 0];
    pushBitsMsb(bits, 0b00110000 + 65, 8);
    pushBitsMsb(bits, 0b0000001, 7);
    pushBitsMsb(bits, 0b11110, 5);
    assert.throws(() => runDecoder(encodeSafeBase91(packBits(bits)), 10, true), /b91/);
  }
  // Out-of-bounds backreference: literal 'A', then len 257, dist 1 (db = 2 > q = 1)
  {
    const bits = [1, 1, 0];
    pushBitsMsb(bits, 0b00110000 + 65, 8);
    pushBitsMsb(bits, 0b0000001, 7);
    pushBitsMsb(bits, 0b00001, 5);
    assert.throws(() => runDecoder(encodeSafeBase91(packBits(bits)), 4, true), /b91/);
  }

  // Invalid UTF-8 sequences rejected via strict TextDecoder
  const invalidUtf8Payloads = [
    Buffer.from([0xff, 0xfe]),
    Buffer.from([0xc0, 0xaf]), // overlong
    Buffer.from([0xe0, 0x80, 0xaf]), // overlong 3-byte
    Buffer.from([0xed, 0xa0, 0x80]), // UTF-16 surrogate U+D800
    Buffer.from([0xf4, 0x90, 0x80, 0x80]), // > U+10FFFF
    Buffer.from([0xe2, 0x82]), // truncated 3-byte
  ];
  for (const badBuf of invalidUtf8Payloads) {
    const badB91 = encodeSafeBase91(zlib.deflateRawSync(badBuf, { level: 9 }));
    assert.throws(() => runDecoder(badB91, badBuf.length), /b91/);
  }
});

test('packDeflateBase91Expr builds valid standalone & shared-global expressions and decodes 205KB payload rapidly', () => {
  const big = JSON.stringify({
    rows: Array.from({ length: 800 }, (_, i) => ({
      id: `item-${i}`,
      title: `黑曜棱镜性能测试条目 #${i}`,
      css: '.ag-cs-dock{display:flex;align-items:center;gap:8px}',
    })),
  });
  const expr = packDeflateBase91Expr(big, { forceB91: true });
  const sharedExpr = packDeflateBase91Expr(big, { forceB91: true, sharedGlobal: true });
  assert.ok(sharedExpr.includes('globalThis.__agB91'));

  const fnSandbox = { TextDecoder };
  const t0 = performance.now();
  const decoded = vm.runInNewContext(expr, fnSandbox, { timeout: 2000 });
  const elapsedMs = performance.now() - t0;
  assert.equal(decoded, big);
  assert.equal(vm.runInNewContext(sharedExpr, { TextDecoder }, { timeout: 2000 }), big);
  console.log(
    `[pack-deflate-b91] decBytes=${Buffer.byteLength(PACK_DEFLATE_B91_DEC, 'utf8')}B raw=${Buffer.byteLength(big, 'utf8')}B expr=${Buffer.byteLength(expr, 'utf8')}B decode=${elapsedMs.toFixed(2)}ms`
  );
  assert.ok(elapsedMs < 200, `Unexpectedly slow decode: ${elapsedMs}ms`);
});
