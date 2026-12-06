# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ZQ051031/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ZQ051031/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261206)

A short-solution Rubik's Cube solver for the make.fun
`rubiks-cube-solver-01-run-20261206` competition. It reads each scrambled cube
(a 54-letter Kociemba facelet string in `cube.txt`) and answers with a move
string in the half-turn metric that solves it, aiming well under the house
baseline's ~21 moves.

## Setup

Requires Node.js 22.18 or later (type stripping for `.ts` files). No
dependencies, nothing to install:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

The program reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt` for every instance id and
writes `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (one move string per cube,
moves separated by spaces). Defaults are `/input` and `/output`.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in
`main.ts`:

- **Cubie model.** Corners and edges with permutations and orientations;
  the six face turns are the only moves.
- **Phase 1** drives the cube into the subgroup `<U,D,R2,F2,L2,B2>` — all
  corners and edges oriented, slice edges in the middle layer — tracked by
  the twist (3^7), flip (2^11) and slice (495) coordinates.
- **Phase 2** solves inside the subgroup using only U, D, R2, F2, L2, B2,
  tracked by corner permutation (20160), edge permutation (20160) and the
  slice permutation (24), plus corner parity.
- **Pruning tables** are exact breadth-first distances built at startup:
  slice×twist, slice×flip, twist×flip, and slice×corner×parity,
  slice×edge×parity for phase 2. The combined twist×flip table bounds
  phase 1 far tighter than the slice tables alone. They make the search
  admissible, so no solution is missed for the depths explored.
- **Six variants.** Each cube is solved from three phase-1 axes (U/D, F/B,
  R/L, reached by rotating the cube state) times the cube and its inverse,
  and the shortest solution found is kept.
- **Search.** Iterative-deepening depth-first search over phase-1 depths,
  completing each phase-1 prefix in phase 2. Unlike a first-solution
  solver, it keeps searching after the first solution for shorter ones
  until a deterministic node budget is spent (30M nodes per cube by
  default, 5M per variant, overridable with `NODES_PER_CUBE`), so the
  answer is the shortest solution found within the budget. The search
  counts nodes, never the clock, so outputs are identical on repeat runs.

## Measured results

On the kit's practice set and two random 10-cube sets drawn from the
competition's distribution (16–18-move scrambles, no cancelling
neighbours), with the default budget, about 20 s per 10-cube set:

| set | this solver | house two-phase 1.0.0 |
| --- | --- | --- |
| practice | 7058 / 10000, mean 19.0 moves | 5896 / 10000, mean 21.6 |
| random set 1 | 7619 / 10000, mean 17.4 moves | — |
| random set 2 | 8522 / 10000, mean 16.5 moves | — |

Every cube solved. Scores were verified by replaying each solution on the
scrambled cube with an independent 3D-sticker model and the competition's
points formula (200 + 800 × min(1, par/moves)²).

## Files

- `main.ts` — the whole solver: cubie model, facelet parsing, coordinates,
  move and pruning tables, two-phase search over six variants, and the
  input/output driver.
