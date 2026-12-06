// main.ts — a Kociemba two-phase Rubik's Cube solver, v2, for make.fun
// rubiks-cube-solver-01-run-20261206.
//
// Reads $MAKEFUN_INPUT_DIR/<id>/cube.txt (54-letter Kociemba facelet string,
// faces U,R,F,D,L,B) and writes a half-turn-metric move string to
// $MAKEFUN_OUTPUT_DIR/<id>/solution.txt.
//
// Method: two-phase search with best-so-far improvement. Phase 1 drives the
// cube into <U,D,R2,F2,L2,B2> (oriented pieces, slice edges in the middle
// layer); phase 2 solves inside it. The search runs on six variants of each
// cube — three phase-1 axes (U/D, F/B, R/L, reached by whole-cube rotations)
// times the cube and its inverse — and keeps the shortest solution found.
// Pruning tables are exact breadth-first distances built at startup, among
// them a combined twist x flip table that bounds phase 1 far tighter than
// the slice tables alone. The search is budgeted by nodes, never by the
// clock, so two runs write identical bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- cubie model
// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; edges UR,UF,UL,UB,DR,DF,DL,DB,
// FR,FL,BL,BR. Each face entry is [corner perm, corner twist, edge perm,
// edge flip] for one clockwise quarter turn of that face.
const TURNS: number[][][] = [
  [[3, 0, 1, 2, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  [[4, 1, 2, 0, 7, 5, 6, 3], [2, 0, 0, 1, 1, 0, 0, 2], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  [[1, 5, 2, 3, 0, 4, 6, 7], [1, 2, 0, 0, 2, 1, 0, 0], [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]],
  [[0, 1, 2, 3, 5, 6, 7, 4], [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  [[0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 2, 0, 0, 2, 1, 0], [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  [[0, 1, 3, 7, 4, 5, 2, 6], [0, 0, 1, 2, 0, 0, 2, 1], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1]],
];

class Cube {
  cp: number[]; co: number[]; ep: number[]; eo: number[];
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7]; this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  face(f: number): void {
    const [pc, oc, pe, oe] = TURNS[f];
    const cp = new Array(8); const co = new Array(8); const ep = new Array(12); const eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = this.cp[pc[i]]; co[i] = (this.co[pc[i]] + oc[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = this.ep[pe[i]]; eo[i] = (this.eo[pe[i]] + oe[i]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
  }
  // Move m = face * 3 + power (0 = quarter, 1 = half, 2 = quarter prime).
  turn(m: number): void { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) this.face(f); }
  apply(moves: number[]): Cube { for (const m of moves) this.turn(m); return this; }
  solved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  inverse(): Cube {
    const c = new Cube();
    for (let i = 0; i < 8; i++) { c.cp[this.cp[i]] = i; c.co[this.cp[i]] = (3 - this.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { c.ep[this.ep[i]] = i; c.eo[this.ep[i]] = this.eo[i]; }
    return c;
  }
}

// Facelet slots of each corner and edge, and the colour names of each cubie.
const CF = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EF = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function toFacelets(c: Cube): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CF[i][(n + c.co[i]) % 3]] = CC[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EF[i][(n + c.eo[i]) % 2]] = EC[c.ep[i]][n];
  return out.join('');
}

function fromFacelets(s: string): Cube | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  const seenC = new Set<number>(); const seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const j = CC.indexOf(s[CF[i][ori]] + s[CF[i][(ori + 1) % 3]] + s[CF[i][(ori + 2) % 3]]);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]]; const b = s[EF[i][1]];
    let j = EC.indexOf(a + b); let o = 0;
    if (j < 0) { j = EC.indexOf(b + a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- whole-cube rotations
// A different phase-1 axis is reached by rotating the cube state: the stickers
// move by the rotation and their colours are renamed by the same rotation's
// face map, which brings the centres back to standard — a rotated state is a
// genuine cube state, and the solved state is fixed by the rotation. BACK
// maps a face of the rotated cube back to the original face, so a solution of
// the rotated cube maps back move by move (power unchanged).
// rotX: U->F, F->D, D->B, B->U (F/B axis becomes U/D). rotZ: U->L, L->D,
// D->R, R->U (R/L axis becomes U/D).
function rotPerm(kind: 'x' | 'z'): number[] {
  const P = new Array(54);
  const put = (f: number, r: number, c: number, g: number, r2: number, c2: number): void => { P[g * 9 + r2 * 3 + c2] = f * 9 + r * 3 + c; };
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    if (kind === 'x') {
      put(0, r, c, 2, r, c); put(2, r, c, 3, r, c); put(3, r, c, 5, 2 - r, 2 - c);
      put(5, r, c, 0, 2 - r, 2 - c); put(1, r, c, 1, 2 - c, r); put(4, r, c, 4, c, 2 - r);
    } else {
      put(0, r, c, 4, 2 - c, r); put(4, r, c, 3, 2 - c, r); put(3, r, c, 1, 2 - c, r);
      put(1, r, c, 0, 2 - c, r); put(2, r, c, 2, 2 - c, r); put(5, r, c, 5, c, 2 - r);
    }
  }
  return P;
}
const ROTX = rotPerm('x'); const ROTZ = rotPerm('z');
const RELABELX = [2, 1, 3, 5, 4, 0];
const RELABELZ = [4, 0, 2, 1, 3, 5];
const BACKX = [5, 1, 0, 2, 4, 3]; const BACKZ = [1, 3, 2, 4, 0, 5];
const rotateFacelets = (s: string, P: number[]): string => { const o = new Array(54); for (let i = 0; i < 54; i++) o[i] = s[P[i]]; return o.join(''); };
const relabel = (s: string, map: number[]): string => {
  const o = new Array(54);
  for (let i = 0; i < 54; i++) o[i] = FACES[map[FACES.indexOf(s[i])]];
  return o.join('');
};
const rotateState = (s: string, P: number[], map: number[]): string => relabel(rotateFacelets(s, P), map);

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

// Index of a set of pieces inside an array: combination rank (combinadic)
// times k! plus the Lehmer code of the pieces' left-to-right order.
function permRank(arr: number[], pieces: number[]): number {
  let comb = 0; let x = 0; const order: number[] = [];
  for (let j = 0; j < arr.length; j++) {
    const v = arr[j];
    if (v < 0 || pieces.indexOf(v) < 0) continue;
    comb += CNK[j][x + 1]; order.push(v); x++;
  }
  const rem = pieces.slice(); let perm = 0;
  for (let i = 0; i < order.length; i++) {
    const idx = rem.indexOf(order[i]);
    perm += idx * FACT[order.length - 1 - i]; rem.splice(idx, 1);
  }
  return comb * FACT[pieces.length] + perm;
}

function permUnrank(pieces: number[], index: number, n: number): { pos: number[]; order: number[] } {
  const k = pieces.length;
  let comb = (index / FACT[k]) | 0; const perm = index % FACT[k];
  const pos = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let p = i;
    while (p + 1 < n && CNK[p + 1][i + 1] <= comb) p++;
    pos[i] = p; comb -= CNK[p][i + 1];
  }
  const rem = pieces.slice(); const order = new Array(k); let r = perm;
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i]; const idx = (r / f) | 0; r %= f;
    order[i] = rem[idx]; rem.splice(idx, 1);
  }
  return { pos, order };
}

function permPlace(arr: number[], pieces: number[], index: number): void {
  const { pos, order } = permUnrank(pieces, index, arr.length);
  arr.fill(-1);
  for (let i = 0; i < pieces.length; i++) arr[pos[i]] = order[i];
}

const twistOf = (c: Cube): number => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; };
const flipOf = (c: Cube): number => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; };
function twistSet(c: Cube, t: number): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) { const o = t % 3; t = (t / 3) | 0; c.co[i] = o; s += o; }
  c.co[7] = (3 - (s % 3)) % 3; c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
}
function flipSet(c: Cube, f: number): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) { const o = f % 2; f = (f / 2) | 0; c.eo[i] = o; s += o; }
  c.eo[11] = (2 - (s % 2)) % 2; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
}

// Coordinates: 0 twist (2187), 1 flip (2048), 2 slice edges FR..BR (11880),
// 3 first-six corners (20160), 4 first-six edges in the phase-2 sense
// (20160; only valid once phase 1 is done, when those edges sit in the U/D
// layers), 5 edges 0-2 (1320), 6 edges 3-5 (1320).
const SIZES = [2187, 2048, 11880, 20160, 20160, 1320, 1320];
function coordOf(c: Cube, id: number): number {
  switch (id) {
    case 0: return twistOf(c);
    case 1: return flipOf(c);
    case 2: return permRank(c.ep, [8, 9, 10, 11]);
    case 3: return permRank(c.cp, [0, 1, 2, 3, 4, 5]);
    case 4: return permRank(c.ep, [0, 1, 2, 3, 4, 5]);
    case 5: return permRank(c.ep, [0, 1, 2]);
    default: return permRank(c.ep, [3, 4, 5]);
  }
}
function coordSet(c: Cube, id: number, v: number): void {
  switch (id) {
    case 0: twistSet(c, v); break;
    case 1: flipSet(c, v); break;
    case 2: permPlace(c.ep, [8, 9, 10, 11], v); break;
    case 3: permPlace(c.cp, [0, 1, 2, 3, 4, 5], v); break;
    case 4: permPlace(c.ep, [0, 1, 2, 3, 4, 5], v); break;
    case 5: permPlace(c.ep, [0, 1, 2], v); break;
    default: permPlace(c.ep, [3, 4, 5], v); break;
  }
}

// ---------------------------------------------------------------- tables
function buildMoveTable(id: number): Int32Array {
  const size = SIZES[id];
  const tab = new Int32Array(size * 18);
  const c = new Cube();
  for (let i = 0; i < size; i++) {
    coordSet(c, id, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) { c.face(f); tab[i * 18 + f * 3 + p] = coordOf(c, id); }
      c.face(f);
    }
  }
  return tab;
}

function buildMerge(): Int32Array {
  const merge = new Int32Array(336 * 336).fill(-1);
  const c = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      c.ep.fill(-1);
      const px = permUnrank([0, 1, 2], x, 12); const py = permUnrank([3, 4, 5], y, 12);
      let ok = true;
      for (let i = 0; i < 3; i++) { if (c.ep[px.pos[i]] !== -1) { ok = false; break; } c.ep[px.pos[i]] = px.order[i]; }
      if (ok) for (let i = 0; i < 3; i++) { if (c.ep[py.pos[i]] !== -1) { ok = false; break; } c.ep[py.pos[i]] = py.order[i]; }
      if (ok) merge[x * 336 + y] = permRank(c.ep, [0, 1, 2, 3, 4, 5]);
    }
  }
  return merge;
}

// Exact breadth-first distances from the solved state over the given moves.
function prune(size: number, solved: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const tab = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  let qh = 0; let qt = 0;
  tab[solved] = 0; q[qt++] = solved;
  while (qh < qt) {
    const i = q[qh++]; const d = tab[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (tab[j] === 255) { tab[j] = d; q[qt++] = j; }
    }
  }
  return tab;
}

/** Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IDX2 = new Int8Array(18).fill(-1);
MOVES2.forEach((m, k) => { IDX2[m] = k; });
const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

// Moves allowed after a move of face `last` (6 = none): never the same face
// twice running, and opposite faces only in the order U D, R L, F B.
function nextMoves(moves: number[]): number[][] {
  const out: number[][] = [];
  for (let last = 0; last <= 6; last++) {
    out.push(moves.filter((m) => {
      const f = (m / 3) | 0;
      return f !== last && !(last < 6 && last >= 3 && f === last - 3);
    }));
  }
  return out;
}
const NEXT1 = nextMoves(ALL18);
const NEXT2 = nextMoves(MOVES2);

interface Tables {
  twistT: Int32Array; flipT: Int32Array; frT: Int32Array; cornerT: Int32Array;
  edgeT: Int32Array; e03T: Int32Array; e35T: Int32Array; merge: Int32Array;
  sliceT: Int32Array; sperT: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array; twistFlip: Uint8Array;
  p2corner: Uint8Array; p2edge: Uint8Array;
}
let T: Tables | null = null;

function initTables(): void {
  if (T) return;
  const twistT = buildMoveTable(0); const flipT = buildMoveTable(1); const frT = buildMoveTable(2);
  const cornerT = buildMoveTable(3); const edgeT = buildMoveTable(4);
  const e03T = buildMoveTable(5); const e35T = buildMoveTable(6);
  const merge = buildMerge();
  const sliceT = new Int32Array(495 * 18);
  for (let s = 0; s < 495; s++) for (let m = 0; m < 18; m++) sliceT[s * 18 + m] = (frT[s * 24 * 18 + m] / 24) | 0;
  const sperT = new Int32Array(24 * 10);
  // Slice-permutation transitions must be read off a state whose slice edges
  // actually sit in the middle layer (combination 494), not combination 0.
  for (let p = 0; p < 24; p++) for (let k = 0; k < 10; k++) sperT[p * 10 + k] = frT[(494 * 24 + p) * 18 + MOVES2[k]] % 24;
  const solvedFr = permRank(new Cube().ep, [8, 9, 10, 11]); // 11856; slice 494
  const sliceTwist = prune(495 * 2187, (solvedFr / 24) | 0, ALL18, (i, m) => twistT[((i / 495) | 0) * 18 + m] * 495 + sliceT[(i % 495) * 18 + m]);
  const sliceFlip = prune(495 * 2048, (solvedFr / 24) | 0, ALL18, (i, m) => flipT[((i / 495) | 0) * 18 + m] * 495 + sliceT[(i % 495) * 18 + m]);
  const twistFlip = prune(2187 * 2048, 0, ALL18, (i, m) => twistT[((i / 2048) | 0) * 18 + m] * 2048 + flipT[(i % 2048) * 18 + m]);
  const p2corner = prune(20160 * 24 * 2, 0, MOVES2, (i, m) => {
    const parity = i % 2; const sper = ((i / 2) | 0) % 24; const c = (i / 48) | 0;
    return (cornerT[c * 18 + m] * 24 + sperT[sper * 10 + IDX2[m]]) * 2 + (parity ^ ((m % 3 === 1) ? 0 : 1));
  });
  const p2edge = prune(20160 * 24 * 2, 0, MOVES2, (i, m) => {
    const parity = i % 2; const sper = ((i / 2) | 0) % 24; const e = (i / 48) | 0;
    return (edgeT[e * 18 + m] * 24 + sperT[sper * 10 + IDX2[m]]) * 2 + (parity ^ ((m % 3 === 1) ? 0 : 1));
  });
  T = { twistT, flipT, frT, cornerT, edgeT, e03T, e35T, merge, sliceT, sperT, sliceTwist, sliceFlip, twistFlip, p2corner, p2edge };
}

// ---------------------------------------------------------------- search
const NODES_PER_CUBE = Number(process.env.NODES_PER_CUBE ?? 30000000);
const MAXD1 = 12;

function solveVariant(cube: Cube, budget: number): number[] | null {
  const t = T as Tables;
  const flip0 = flipOf(cube); const twist0 = twistOf(cube);
  const fr0 = permRank(cube.ep, [8, 9, 10, 11]);
  const corner0 = permRank(cube.cp, [0, 1, 2, 3, 4, 5]);
  const e03_0 = permRank(cube.ep, [0, 1, 2]);
  const e35_0 = permRank(cube.ep, [3, 4, 5]);
  let parity0 = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) parity0 ^= 1;
  const slice0 = (fr0 / 24) | 0;
  const path = new Int8Array(40);
  let best: number[] | null = null;
  let bestLen = 23;
  let nodes = 0;
  let stop = false;
  const dist1 = (flip: number, twist: number, slice: number): number => {
    const a = t.sliceFlip[flip * 495 + slice];
    const b = t.sliceTwist[twist * 495 + slice];
    const c = t.twistFlip[twist * 2048 + flip];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  };
  const dist2 = (edge: number, corner: number, sper: number, parity: number): number => {
    const a = t.p2edge[(edge * 24 + sper) * 2 + parity];
    const b = t.p2corner[(corner * 24 + sper) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(depth: number, togo: number, edge: number, corner: number, sper: number, parity: number, last: number): boolean {
    if (++nodes > budget) { stop = true; return false; }
    if (togo === 0) return dist2(edge, corner, sper, parity) === 0;
    if (dist2(edge, corner, sper, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, t.edgeT[edge * 18 + m], t.cornerT[corner * 18 + m], t.sperT[sper * 10 + IDX2[m]], parity ^ ((m % 3 === 1) ? 0 : 1), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let corner = corner0; let fr = fr0; let parity = parity0; let e03 = e03_0; let e35 = e35_0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      corner = t.cornerT[corner * 18 + m]; fr = t.frT[fr * 18 + m]; parity ^= ((m % 3 === 1) ? 0 : 1);
      e03 = t.e03T[e03 * 18 + m]; e35 = t.e35T[e35 * 18 + m];
    }
    const edge = t.merge[e03 * 336 + e35];
    if (edge < 0) return;
    const sper = fr % 24;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(edge, corner, sper, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, edge, corner, sper, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++nodes > budget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, t.flipT[flip * 18 + m], t.twistT[twist * 18 + m], t.sliceT[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 <= MAXD1 && d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

const invertMoves = (ms: number[]): number[] => ms.slice().reverse().map((m) => (m / 3 | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3)));
const remapMoves = (ms: number[], back: number[]): number[] => ms.map((m) => back[(m / 3) | 0] * 3 + (m % 3));

function solveCube(cube: Cube): number[] | null {
  const budget = (NODES_PER_CUBE / 6) | 0;
  let best: number[] | null = null;
  let bestLen = 23;
  const facelets = toFacelets(cube);
  const invFacelets = toFacelets(cube.inverse());
  // Six variants: three axes x {cube, inverse}. Each entry: the cube to solve
  // plus how to map its solution back to moves on the original cube.
  const variants: { s: string; inv: boolean; back: number[] | null }[] = [
    { s: facelets, inv: false, back: null },
    { s: invFacelets, inv: true, back: null },
    { s: rotateState(facelets, ROTX, RELABELX), inv: false, back: BACKX },
    { s: rotateState(invFacelets, ROTX, RELABELX), inv: true, back: BACKX },
    { s: rotateState(facelets, ROTZ, RELABELZ), inv: false, back: BACKZ },
    { s: rotateState(invFacelets, ROTZ, RELABELZ), inv: true, back: BACKZ },
  ];
  for (const v of variants) {
    if (bestLen <= 16) break;
    const vc = fromFacelets(v.s);
    if (vc === null) continue;
    const sol = solveVariant(vc, budget);
    if (sol === null) continue;
    let ms = sol;
    if (v.back !== null) ms = remapMoves(ms, v.back);
    if (v.inv) ms = invertMoves(ms);
    if (ms.length < bestLen) { best = ms; bestLen = ms.length; }
  }
  return best;
}

// ---------------------------------------------------------------- driver
const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(IN).sort()) {
  const cube = fromFacelets(readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
