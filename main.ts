// Sandbox entrypoint, Walrus Prediction Desk
// (predicted-predictions-week-01).
//
// The grading sandbox is offline and secret-free; its only
// deliverable is the bind receipt. Copy PREDICTED.json from the
// repository root (/bot) to /output, failing loudly if missing.
// Live paper trading runs on our own machine via node/bot.mjs.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const sourceDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const targetDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const receiptIn = join(sourceDir, 'PREDICTED.json');
const receiptOut = join(targetDir, 'PREDICTED.json');

if (!existsSync(receiptIn)) {
  console.error(`missing bind receipt: ${receiptIn}`);
  process.exit(1);
}
mkdirSync(targetDir, { recursive: true });
try {
  copyFileSync(receiptIn, receiptOut);
  console.log(`bind receipt copied to ${receiptOut}`);
} catch (error) {
  console.error(`bind receipt copy error: ${(error as Error).message}`);
  process.exit(1);
}
