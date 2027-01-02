/**
 * Thin entry for `pnpm check:contract`; all logic and its branches live in
 * `src/kinetic/scoring-contract/cli.ts` inside the measured tree.
 *
 * @module scripts/deterministic-contract
 */

import { runScoringContractCli } from '../src/kinetic/scoring-contract/cli.js';

process.exitCode = await runScoringContractCli(process.argv.slice(2));
