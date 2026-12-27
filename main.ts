// Calm Harbor Forecasts — sandbox entrypoint (Node 22, stdlib only).
//
// The grader runs this offline with no secrets. Its single job is to
// copy the bind-by-receipt file that sits beside this script into the
// output directory, byte for byte. The live trading bot lives in
// node/bot.mjs and runs on the entrant's own machine; nothing here
// touches the network.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const sourceDir = process.env.MAKEFUN_BOT_DIR ?? here;
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(join(sourceDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
} catch (err) {
  console.error(`could not copy PREDICTED.json from ${sourceDir}: ${(err as Error).message}`);
  process.exit(1);
}
