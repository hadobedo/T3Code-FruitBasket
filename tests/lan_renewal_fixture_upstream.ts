// Loads upstream T3 code from the pinned local checkout (upstream.rev) for the
// LAN renewal fixture. Offline: packages resolve to $RNPS5/mobile-deps, which
// carries the same effect release upstream pins (4.2.0); @noble/hashes is the
// 2.x build there (same sha256). The one package not on disk, @noble/curves,
// is replaced by p256Verify below (a plain ES256
// check); every proof it accepts is checked again with node:crypto so a wrong
// substitute cannot make a test pass.
import { createPublicKey, verify as nodeVerify } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const here = import.meta.dir;
export const rnps5 = process.env.RNPS5 || join(process.env.TMPDIR || join(process.env.HOME!, ".cache/tmp"), "rnps5");
export const t3Source = process.env.T3_SOURCE || join(rnps5, "src/t3code");
const deps = join(rnps5, "mobile-deps/node_modules");

// --- P-256 ECDSA verify over a 32-byte digest (what upstream asks noble for:
// prehash false, compact r||s, uncompressed public key, high S accepted).
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const G: Pt = [
  0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n,
  0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n,
];
type Pt = [bigint, bigint] | null;
const mod = (a: bigint, m: bigint) => ((a % m) + m) % m;
function inv(a: bigint, m: bigint) {
  let [r0, r1, s0, s1] = [mod(a, m), m, 1n, 0n];
  while (r1) {
    const q = r0 / r1;
    [r0, r1, s0, s1] = [r1, r0 - q * r1, s1, s0 - q * s1];
  }
  return mod(s0, m);
}
function add(p: Pt, q: Pt): Pt {
  if (!p) return q;
  if (!q) return p;
  let l: bigint;
  if (p[0] === q[0]) {
    if (mod(p[1] + q[1], P) === 0n) return null;
    l = mod((3n * p[0] * p[0] - 3n) * inv(2n * p[1], P), P);
  } else l = mod((q[1] - p[1]) * inv(q[0] - p[0], P), P);
  const x = mod(l * l - p[0] - q[0], P);
  return [x, mod(l * (p[0] - x) - p[1], P)];
}
function mul(k: bigint, p: Pt): Pt {
  let r: Pt = null;
  for (; k; k >>= 1n, p = add(p, p)) if (k & 1n) r = add(r, p);
  return r;
}
const big = (b: Uint8Array) => BigInt("0x" + (Buffer.from(b).toString("hex") || "0"));
export function p256Verify(sig: Uint8Array, hash: Uint8Array, pub: Uint8Array, opts?: { prehash?: boolean; format?: string }) {
  if (opts?.prehash !== false || opts?.format !== "compact") throw Error("unexpected noble options");
  if (sig.length !== 64 || hash.length !== 32 || pub.length !== 65 || pub[0] !== 4) return false;
  const Q: Pt = [big(pub.subarray(1, 33)), big(pub.subarray(33))];
  if (Q[0] >= P || Q[1] >= P || mod(Q[1] * Q[1] - (Q[0] ** 3n - 3n * Q[0] + B), P) !== 0n) return false;
  const r = big(sig.subarray(0, 32)), s = big(sig.subarray(32));
  if (!r || !s || r >= N || s >= N) return false;
  const w = inv(s, N);
  const R = add(mul(mod(big(hash) * w, N), G), mul(mod(r * w, N), Q));
  return !!R && mod(R[0], N) === r;
}

// An independent second check of the same signature with OpenSSL.
export function opensslAgrees(proof: string): boolean {
  const [h, p, s] = proof.split(".");
  const jwk = JSON.parse(Buffer.from(h, "base64url").toString()).jwk;
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" });
  return nodeVerify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
}

// Stages upstream files byte for byte from the pinned commit (git show
// <rev>:<path>, so local edits in the checkout cannot leak in) next to an
// offline node_modules, then imports them.
const UPSTREAM_FILES = [
  "packages/shared/src/dpop.ts",
  "packages/shared/src/dpopCommon.ts",
  "packages/shared/src/relaySigning.ts",
  "apps/server/src/auth/EnvironmentAuth.ts",
  "apps/server/src/auth/SessionStore.ts",
  "packages/contracts/src/auth.ts",
  "packages/client-runtime/src/connection/model.ts",
];

export function pinnedRevision() {
  const want = readFileSync(join(here, "..", "upstream.rev"), "utf8").trim();
  const head = Bun.spawnSync(["git", "-C", t3Source, "rev-parse", "HEAD"]).stdout.toString().trim();
  return { want, head, ok: want === head };
}

function show(rev: string, path: string): string {
  const r = Bun.spawnSync(["git", "-C", t3Source, "show", `${rev}:${path}`]);
  if (r.exitCode !== 0) throw Error(`pinned file missing: ${path}`);
  return r.stdout.toString();
}

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export async function loadUpstream(work: string) {
  const rev = pinnedRevision();
  if (!rev.ok) throw Error(`T3 checkout at ${rev.head || "?"} but upstream.rev pins ${rev.want}`);
  const sources: Record<string, string> = {};
  for (const f of UPSTREAM_FILES) {
    sources[f] = show(rev.want, f);
    write(join(work, "t3", f), sources[f]);
  }
  const nm = join(work, "node_modules");
  rmSync(join(nm, "effect"), { force: true, recursive: true });
  mkdirSync(nm, { recursive: true });
  symlinkSync(join(deps, "effect"), join(nm, "effect"));
  write(join(nm, "@noble/hashes/package.json"), JSON.stringify({ name: "@noble/hashes", type: "module", exports: { "./sha2": "./sha2.js" } }));
  write(join(nm, "@noble/hashes/sha2.js"), `export { sha256 } from ${JSON.stringify(join(deps, "@noble/hashes/sha2.js"))};\n`);
  write(join(nm, "@noble/curves/package.json"), JSON.stringify({ name: "@noble/curves", type: "module", exports: { "./nist": "./nist.ts" } }));
  write(join(nm, "@noble/curves/nist.ts"), `import { p256Verify } from ${JSON.stringify(import.meta.path)};\nexport const p256 = { verify: p256Verify };\n`);
  const dpop = await import(join(work, "t3/packages/shared/src/dpop.ts"));
  return { revision: rev.want, dpop, sources };
}

// A constant as upstream source spells it, e.g. constant(src, "RENEWABLE_ACCESS_TOKEN_TTL").
export function constant(source: string, name: string): string {
  const m = source.match(new RegExp(`(?:export )?const ${name}\\s*=\\s*([^;]+);`));
  if (!m) throw Error(`upstream constant ${name} not found`);
  return m[1].replace(/\s+/g, " ").trim();
}
