import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const VALID_TIERS = new Set(['1', '2', '3', '4', '5', 'all']);
const VALID_AREAS = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'all']);

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  let tier = 'all';
  let area = 'all';
  let concurrency = 1;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        'Usage: node tests/run-e2e.mjs [--tier=1|2|3|4|5|all] [--area=a|b|c|d|e|f|all] [--test-concurrency=1]\n'
      );
      process.exit(0);
    }
    if (arg.startsWith('--tier=')) {
      tier = arg.slice('--tier='.length).toLowerCase();
      if (!VALID_TIERS.has(tier)) {
        throw new Error(`Invalid --tier value: "${tier}". Expected 1|2|3|4|5|all.`);
      }
      continue;
    }
    if (arg.startsWith('--area=')) {
      area = arg.slice('--area='.length).toLowerCase();
      if (!VALID_AREAS.has(area)) {
        throw new Error(`Invalid --area value: "${area}". Expected a|b|c|d|e|f|all.`);
      }
      continue;
    }
    if (arg.startsWith('--test-concurrency=')) {
      const raw = arg.slice('--test-concurrency='.length);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --test-concurrency value: "${raw}". Expected positive integer.`);
      }
      concurrency = parsed;
      continue;
    }
    throw new Error(`Unknown CLI flag: "${arg}". Run with --help for usage.`);
  }

  return { tier, area, concurrency };
}

/**
 * @param {string} tier
 * @param {string} area
 * @param {string} filename
 * @returns {boolean}
 */
function matchesArea(tier, area, filename) {
  if (!filename.endsWith('.test.mjs')) return false;
  if (area === 'all') return true;
  const lower = filename.toLowerCase();
  if (tier === '1' || tier === '2') {
    return lower.startsWith(`area-${area}-`);
  }
  if (tier === '3') {
    return (
      lower.startsWith(`area-${area}-`) ||
      lower.includes(`-${area}-`) ||
      lower.includes(`pair-${area}`) ||
      lower.includes('pairwise')
    );
  }
  return (
    lower.startsWith(`area-${area}-`) ||
    lower.startsWith(`scenario-${area}-`) ||
    lower.includes(`-${area}-`) ||
    lower.includes('scenarios')
  );
}

/**
 * @param {string} tierOption
 * @param {string} areaOption
 * @returns {string[]}
 */
function collectTestFiles(tierOption, areaOption) {
  const tiers = tierOption === 'all' ? ['1', '2', '3', '4', '5'] : [tierOption];
  /** @type {string[]} */
  const files = [];

  for (const t of tiers) {
    const dir = path.join(TESTS_DIR, `tier${t}`);
    if (!fs.existsSync(dir)) continue;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const matched = entries
      .filter((entry) => entry.isFile() && matchesArea(t, areaOption, entry.name))
      .map((entry) => path.join(dir, entry.name))
      .sort((a, b) => a.localeCompare(b));
    files.push(...matched);
  }

  return files;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  const files = collectTestFiles(parsed.tier, parsed.area);
  if (files.length === 0) {
    process.stderr.write(
      `No test files matched --tier=${parsed.tier} --area=${parsed.area} under ${TESTS_DIR}.\n`
    );
    process.exit(1);
  }

  const args = [
    '--test',
    `--test-concurrency=${parsed.concurrency}`,
    '--test-reporter=spec',
    ...files
  ];

  const result = spawnSync(process.execPath, args, {
    cwd: path.resolve(TESTS_DIR, '..'),
    stdio: 'inherit'
  });

  if (result.error) {
    process.stderr.write(`Failed to execute node --test: ${result.error.message}\n`);
    process.exit(1);
  }

  process.exit(result.status ?? 1);
}

main();
