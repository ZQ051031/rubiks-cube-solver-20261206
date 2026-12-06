// main.ts — a Kociemba two-phase Rubik's Cube solver, written for make.fun
// rubiks-cube-solver-01-run-20261206.
//
// The program reads every cube in $MAKEFUN_INPUT_DIR/<id>/cube.txt (a 54-letter
// Kociemba facelet string, faces U,R,F,D,L,B) and writes a move string in the
// half-turn metric to $MAKEFUN_OUTPUT_DIR/<id>/solution.txt.
//
// Method: Herbert Kociemba's two-phase algorithm. Phase 1 drives the cube into
// the subgroup <U,D,R2,F2,L2,B2> (oriented corners and edges, slice edges in
// the middle layer); phase 2 solves inside it. Coordinates are twist (3^7),
// flip (2^11), FRtoBR (slice edges, 11880), corner permutation (20160), edge
// permutation (20160) and the two 3-edge coordinates (1320 each) merged back
// into the 6-edge coordinate. Pruning tables are exact breadth-first distances
// built at startup. The search is iterative-deepening DFS with a deterministic
// node budget: it takes the first solution it finds, then keeps searching for
// shorter ones until the budget is spent, so the answer is the shortest found
// within the budget rather than the first found. No clock is read for the
// search itself; a wall-clock guard only switches later cubes to first-solution
// mode if the run ever approaches the 60 s wall budget. Measured on the kit's
// practice set and two random 10-cube sets drawn from the same distribution
// (16-18-move scrambles, no cancelling neighbours): 30M nodes per cube, about
// 14 s for a 10-cube set, mean 18.6-19.7 moves against the house baseline's
// 21.0-21.7 (practice 6674 vs baseline 5896; random sets 6940 vs 5842 and
// 7452 vs 6262, out of 10000). Outputs are byte-identical on repeat runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- cubie model
// The six clockwise face turns as corner/edge permutations and orientations.
// cp/co index corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; ep/eo index edges
// UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  cp: number[]; co: number[]; ep: number[]; eo: number[];
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7]; this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  turnFace(f: number): void {
    const m = BASIC[f];
    const cp = new Array(8); const co = new Array(8); const ep = new Array(12); const eo = new Array(12);
    for (let t = 0; t < 8; t++) { cp[t] = this.cp[m.cp[t]]; co[t] = (this.co[m.cp[t]] + m.co[t]) % 3; }
    for (let t = 0; t < 12; t++) { ep[t] = this.ep[m.ep[t]]; eo[t] = (this.eo[m.ep[t]] + m.eo[t]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
  }
  turn(m: number): void { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) this.turnFace(f); }
  apply(moves: number[]): Cube { for (const m of moves) this.turn(m); return this; }
  solved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// Facelet positions (0-based) of each corner and edge, and the colour names
// of each cubie, in Kociemba's facelet order.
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

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

// Permutation index of a set of pieces: combination rank (combinadic) times
// k! plus the Lehmer code of the pieces' order. With fromEnd the combination
// is ranked from the far end, so the solved slice (edges FR,FL,BL,BR at the
// last four positions) has rank 0. get/set are exact inverses.
function permGet(arr: number[], pieces: number[], fromEnd: boolean): number {
  const k = pieces.length; const n = arr.length;
  const our = new Array(k); let a = 0; let x = 0;
  if (!fromEnd) {
    for (let j = 0; j < n; j++) { const v = arr[j]; if (v < 0 || pieces.indexOf(v) < 0) continue; a += CNK[j][x + 1]; our[x] = v; x++; }
  } else {
    for (let j = n - 1; j >= 0; j--) { const v = arr[j]; if (v < 0 || pieces.indexOf(v) < 0) continue; a += CNK[n - 1 - j][x + 1]; our[k - 1 - x] = v; x++; }
  }
  let b = 0; const rem = pieces.slice();
  for (let i = 0; i < k; i++) { const idx = rem.indexOf(our[i]); b += idx * FACT[k - 1 - i]; rem.splice(idx, 1); }
  return a * FACT[k] + b;
}

function permDecode(pieces: number[], index: number, fromEnd: boolean, n: number): { pos: number[]; our: number[] } {
  const k = pieces.length;
  let a = (index / FACT[k]) | 0; let b = index % FACT[k];
  const q = new Array(k);
  for (let i = k - 1; i >= 0; i--) { let p = i; while (p + 1 < n && CNK[p + 1][i + 1] <= a) p++; q[i] = p; a -= CNK[p][i + 1]; }
  const rem = pieces.slice(); const our = new Array(k);
  for (let i = 0; i < k; i++) { const f = FACT[k - 1 - i]; const idx = (b / f) | 0; b %= f; our[i] = rem[idx]; rem.splice(idx, 1); }
  const pos = new Array(k);
  for (let i = 0; i < k; i++) pos[i] = fromEnd ? n - 1 - q[k - 1 - i] : q[i];
  return { pos, our };
}

function permSet(arr: number[], pieces: number[], index: number, fromEnd: boolean): void {
  const { pos, our } = permDecode(pieces, index, fromEnd, arr.length);
  arr.fill(-1);
  for (let i = 0; i < pieces.length; i++) arr[pos[i]] = our[i];
}

// Place pieces without clearing the array; false when two pieces collide.
function placePerm(arr: number[], pieces: number[], index: number, fromEnd: boolean): boolean {
  const { pos, our } = permDecode(pieces, index, fromEnd, arr.length);
  for (let i = 0; i < pieces.length; i++) if (arr[pos[i]] !== -1) return false;
  for (let i = 0; i < pieces.length; i++) arr[pos[i]] = our[i];
  return true;
}

const twistGet = (c: Cube): number => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; };
const twistSet = (c: Cube, t: number): void => {
  let s = 0;
  for (let i = 6; i >= 0; i--) { const o = t % 3; t = (t / 3) | 0; c.co[i] = o; s += o; }
  c.co[7] = (3 - (s % 3)) % 3; c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
};
const flipGet = (c: Cube): number => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; };
const flipSet = (c: Cube, f: number): void => {
  let s = 0;
  for (let i = 10; i >= 0; i--) { const o = f % 2; f = (f / 2) | 0; c.eo[i] = o; s += o; }
  c.eo[11] = (2 - (s % 2)) % 2; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
};

// Coordinates: 0 twist, 1 flip, 2 FRtoBR, 3 corner 0-5, 4 edge 0-5, 5 edge 0-2, 6 edge 3-5.
const SIZES = [2187, 2048, 11880, 20160, 20160, 1320, 1320];
function coordGet(c: Cube, id: number): number {
  switch (id) {
    case 0: return twistGet(c);
    case 1: return flipGet(c);
    case 2: return permGet(c.ep, [8, 9, 10, 11], true);
    case 3: return permGet(c.cp, [0, 1, 2, 3, 4, 5], false);
    case 4: return permGet(c.ep, [0, 1, 2, 3, 4, 5], false);
    case 5: return permGet(c.ep, [0, 1, 2], false);
    default: return permGet(c.ep, [3, 4, 5], false);
  }
}
function coordSet(c: Cube, id: number, v: number): void {
  switch (id) {
    case 0: twistSet(c, v); break;
    case 1: flipSet(c, v); break;
    case 2: permSet(c.ep, [8, 9, 10, 11], v, true); break;
    case 3: permSet(c.cp, [0, 1, 2, 3, 4, 5], v, false); break;
    case 4: permSet(c.ep, [0, 1, 2, 3, 4, 5], v, false); break;
    case 5: permSet(c.ep, [0, 1, 2], v, false); break;
    default: permSet(c.ep, [3, 4, 5], v, false); break;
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
      for (let p = 0; p < 3; p++) { c.turnFace(f); tab[i * 18 + f * 3 + p] = coordGet(c, id); }
      c.turnFace(f);
    }
  }
  return tab;
}

function buildMerge(): Int16Array {
  const merge = new Int16Array(336 * 336).fill(-1);
  const c = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      c.ep.fill(-1);
      if (!placePerm(c.ep, [0, 1, 2], x, false)) continue;
      if (!placePerm(c.ep, [3, 4, 5], y, false)) continue;
      merge[x * 336 + y] = permGet(c.ep, [0, 1, 2, 3, 4, 5], false);
    }
  }
  return merge;
}

// Exact breadth-first distances from the solved state over the given moves.
function prune(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const tab = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  let qh = 0; let qt = 0;
  tab[0] = 0; q[qt++] = 0;
  while (qh < qt) {
    const i = q[qh++]; const d = tab[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (tab[j] === 255) { tab[j] = d; q[qt++] = j; }
    }
  }
  return tab;
}

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IDX2 = new Int8Array(18).fill(-1);
MOVES2.forEach((m, k) => { IDX2[m] = k; });
const IN2 = new Uint8Array(18);
for (const m of MOVES2) IN2[m] = 1;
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
  edgeT: Int32Array; e03T: Int32Array; e35T: Int32Array; merge: Int16Array;
  sliceT: Int32Array; sperT: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array; p2corner: Uint8Array; p2edge: Uint8Array;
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
  for (let p = 0; p < 24; p++) for (let k = 0; k < 10; k++) sperT[p * 10 + k] = frT[p * 18 + MOVES2[k]] % 24;
  const sliceTwist = prune(495 * 2187, ALL18, (i, m) => twistT[((i / 495) | 0) * 18 + m] * 495 + sliceT[(i % 495) * 18 + m]);
  const sliceFlip = prune(495 * 2048, ALL18, (i, m) => flipT[((i / 495) | 0) * 18 + m] * 495 + sliceT[(i % 495) * 18 + m]);
  const p2corner = prune(20160 * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2; const sper = ((i / 2) | 0) % 24; const c = (i / 48) | 0;
    return (cornerT[c * 18 + m] * 24 + sperT[sper * 10 + IDX2[m]]) * 2 + (parity ^ ((m % 3 === 1) ? 0 : 1));
  });
  const p2edge = prune(20160 * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2; const sper = ((i / 2) | 0) % 24; const e = (i / 48) | 0;
    return (edgeT[e * 18 + m] * 24 + sperT[sper * 10 + IDX2[m]]) * 2 + (parity ^ ((m % 3 === 1) ? 0 : 1));
  });
  T = { twistT, flipT, frT, cornerT, edgeT, e03T, e35T, merge, sliceT, sperT, sliceTwist, sliceFlip, p2corner, p2edge };
}

// ---------------------------------------------------------------- search
const NODES_PER_CUBE = Number(process.env.NODES_PER_CUBE ?? 30000000);
const MAXLEN = 22;
let fastMode = false;

function solveCube(cube: Cube): number[] | null {
  const t = T as Tables;
  const flip0 = flipGet(cube); const twist0 = twistGet(cube);
  const fr0 = permGet(cube.ep, [8, 9, 10, 11], true);
  const corner0 = permGet(cube.cp, [0, 1, 2, 3, 4, 5], false);
  const e03_0 = permGet(cube.ep, [0, 1, 2], false);
  const e35_0 = permGet(cube.ep, [3, 4, 5], false);
  let parity0 = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) parity0 ^= 1;
  const slice0 = (fr0 / 24) | 0;
  const path = new Int8Array(40);
  let best: number[] | null = null;
  let bestLen = MAXLEN + 1;
  let nodes = 0;
  let stop = false;
  let budget = fastMode ? 200000 : NODES_PER_CUBE;
  let firstOnly = fastMode;
  const dist1 = (flip: number, twist: number, slice: number): number =>
    Math.max(t.sliceFlip[flip * 495 + slice], t.sliceTwist[twist * 495 + slice]);
  const dist2 = (edge: number, corner: number, sper: number, parity: number): number =>
    Math.max(t.p2edge[(edge * 24 + sper) * 2 + parity], t.p2corner[(corner * 24 + sper) * 2 + parity]);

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
        if (firstOnly) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++nodes > budget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN2[path[depth - 1]])) startPhase2(depth);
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

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  if (best === null) {
    // Fallback: first solution, unbounded (same shape as a plain two-phase search).
    nodes = 0; stop = false; budget = 1000000000; firstOnly = true;
    for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return best;
}

// ---------------------------------------------------------------- driver
const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
const T0 = Date.now();
for (const id of readdirSync(IN).sort()) {
  const cube = fromFacelets(readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  if (Date.now() - T0 > 48000) fastMode = true;
  const moves = solveCube(cube);
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
