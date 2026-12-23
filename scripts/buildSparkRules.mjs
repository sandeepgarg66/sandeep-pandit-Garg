import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SPARK_PROJECT_ID = 'sanskar-x-narutoquiz';
export const SPARK_DATABASE_ID = '(default)';
export const LEGACY_ROOT_OWNER_EMAIL = 'sandeepgarg6375494692@gmail.com';
export const SPARK_BOOTSTRAP_OWNER_EMAIL = 'flutterflow6375@gmail.com';
export const GOOGLE_SIGN_IN_PROVIDER_CHECK =
  "request.auth.token.get('firebase', {}).get('sign_in_provider', '') == 'google.com'";

export const PROTECTED_BASENAMES = new Set([
  'firestore.rules',
  'firebase.json',
  'firebase-applet-config.json',
  'draft_firestore.rules'
]);

const HEADER_COMMENT = [
  '// Generated offline by scripts/buildSparkRules.mjs for Spark project bootstrap owner isolation.',
  `// Target project: ${SPARK_PROJECT_ID} | Database: ${SPARK_DATABASE_ID}`,
  `// Bootstrap root owner: verified Google sign-in (${GOOGLE_SIGN_IN_PROVIDER_CHECK}) matching ${SPARK_BOOTSTRAP_OWNER_EMAIL}.`,
  '// Assumptions:',
  '//   1. Generated solely from the baseline firestore.rules without modifying baseline or config files.',
  '//   2. All 3 legacy root-owner email sites (isOwnerEmailToken, users update guard, users delete guard) are replaced.',
  '//   3. Non-Google providers, unverified emails, and the legacy root owner have NO bootstrap privilege here.',
  '//   4. Review manually and validate with the local Firestore Emulator before any future deployment.',
  ''
].join('\n');

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countCaseInsensitive(text, needle) {
  const re = new RegExp(escapeRegExp(needle), 'gi');
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

function countExact(text, needle) {
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  while (offset <= text.length - needle.length) {
    const idx = text.indexOf(needle, offset);
    if (idx === -1) break;
    count += 1;
    offset = idx + needle.length;
  }
  return count;
}

function replaceSingleExactPattern(source, label, pattern, replacer) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly 1 match for ${label} in baseline rules, found ${matches.length}. Refusing to generate Spark rules.`
    );
  }
  return source.replace(pattern, replacer);
}

/**
 * Generates isolated Spark Firestore rules from the baseline firestore.rules source.
 * Fails closed unless all 3 expected legacy owner email sites match their exact structure
 * and zero legacy occurrences remain after transformation.
 */
export function buildSparkRulesFromSource(baselineSource) {
  if (typeof baselineSource !== 'string' || baselineSource.trim().length === 0) {
    throw new Error('Baseline rules source must be a non-empty string.');
  }

  const initialLegacyCount = countCaseInsensitive(baselineSource, LEGACY_ROOT_OWNER_EMAIL);
  if (initialLegacyCount !== 3) {
    throw new Error(
      `Expected exactly 3 legacy root-owner email occurrences in baseline rules, found ${initialLegacyCount}. Refusing to generate Spark rules.`
    );
  }

  if (countCaseInsensitive(baselineSource, SPARK_BOOTSTRAP_OWNER_EMAIL) !== 0) {
    throw new Error(
      'Baseline rules already contain the Spark bootstrap owner email. Expected clean legacy baseline.'
    );
  }

  const ownerTokenPattern = new RegExp(
    `(function\\s+isOwnerEmailToken\\s*\\(\\)\\s*\\{\\r?\\n)(\\s*)return\\s+request\\.auth\\.token\\.get\\('email',\\s*''\\)\\s*==\\s*"${escapeRegExp(LEGACY_ROOT_OWNER_EMAIL)}"\\s*&&(\\r?\\n\\s*)request\\.auth\\.token\\.get\\('email_verified',\\s*false\\)\\s*==\\s*true;`,
    'g'
  );

  const usersUpdateGuardPattern = new RegExp(
    `(isAdmin\\(\\)\\s*&&\\r?\\n\\s*)\\(!\\('email'\\s+in\\s+existing\\(\\)\\)\\s*\\|\\|\\s*existing\\(\\)\\.email\\s*!=\\s*"${escapeRegExp(LEGACY_ROOT_OWNER_EMAIL)}"\\)`,
    'g'
  );

  const usersDeleteGuardPattern = new RegExp(
    `(isAdmin\\(\\)\\s*&&\\r?\\n\\s*userId\\s*!=\\s*request\\.auth\\.uid\\s*&&\\r?\\n\\s*)\\(!\\('email'\\s+in\\s+existing\\(\\)\\)\\s*\\|\\|\\s*existing\\(\\)\\.email\\s*!=\\s*"${escapeRegExp(LEGACY_ROOT_OWNER_EMAIL)}"\\)`,
    'g'
  );

  let next = replaceSingleExactPattern(
    baselineSource,
    'isOwnerEmailToken()',
    ownerTokenPattern,
    (_full, fnHeader, retIndent, nextLineIndent) =>
      `${fnHeader}${retIndent}return request.auth.token.get('email', '') == "${SPARK_BOOTSTRAP_OWNER_EMAIL}" &&${nextLineIndent}request.auth.token.get('email_verified', false) == true &&${nextLineIndent}${GOOGLE_SIGN_IN_PROVIDER_CHECK};`
  );

  next = replaceSingleExactPattern(
    next,
    'users/{userId} allow update root-owner protection',
    usersUpdateGuardPattern,
    (_full, prefix) =>
      `${prefix}(!('email' in existing()) || existing().email != "${SPARK_BOOTSTRAP_OWNER_EMAIL}")`
  );

  next = replaceSingleExactPattern(
    next,
    'users/{userId} allow delete root-owner protection',
    usersDeleteGuardPattern,
    (_full, prefix) =>
      `${prefix}(!('email' in existing()) || existing().email != "${SPARK_BOOTSTRAP_OWNER_EMAIL}")`
  );

  const remainingLegacyCount = countCaseInsensitive(next, LEGACY_ROOT_OWNER_EMAIL);
  if (remainingLegacyCount !== 0) {
    throw new Error(
      `Post-generation validation failed: ${remainingLegacyCount} legacy root-owner email occurrence(s) remain.`
    );
  }

  const sparkEmailCount = countExact(next, SPARK_BOOTSTRAP_OWNER_EMAIL);
  if (sparkEmailCount !== 3) {
    throw new Error(
      `Post-generation validation failed: expected 3 Spark bootstrap owner email occurrences, found ${sparkEmailCount}.`
    );
  }

  const providerCheckCount = countExact(next, GOOGLE_SIGN_IN_PROVIDER_CHECK);
  if (providerCheckCount !== 1) {
    throw new Error(
      `Post-generation validation failed: expected 1 Google sign_in_provider check, found ${providerCheckCount}.`
    );
  }

  return `${HEADER_COMMENT}\n${next}`;
}

export function assertSafeOutputPath(outPath, baselinePath) {
  if (typeof outPath !== 'string' || outPath.trim().length === 0) {
    throw new Error('Explicit --out <new-file-path> argument is required.');
  }

  const resolvedOut = path.resolve(outPath);
  const resolvedBaseline = path.resolve(baselinePath);
  if (resolvedOut === resolvedBaseline) {
    throw new Error('Refusing to overwrite baseline rules file.');
  }

  const baseNameLower = path.basename(resolvedOut).toLowerCase();
  if (PROTECTED_BASENAMES.has(baseNameLower)) {
    throw new Error(`Refusing to write to protected file name "${path.basename(resolvedOut)}".`);
  }

  const parentDir = path.dirname(resolvedOut);
  let parentStat;
  try {
    parentStat = fs.statSync(parentDir);
  } catch {
    throw new Error(`Output directory does not exist: ${parentDir}`);
  }
  if (!parentStat.isDirectory()) {
    throw new Error(`Output parent path is not a directory: ${parentDir}`);
  }

  try {
    const existingStat = fs.lstatSync(resolvedOut);
    if (existingStat.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite existing symlink: ${resolvedOut}`);
    }
    if (existingStat.isDirectory()) {
      throw new Error(`Refusing to write over existing directory: ${resolvedOut}`);
    }
    throw new Error(`Refusing to overwrite existing file: ${resolvedOut}`);
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      return resolvedOut;
    }
    throw err;
  }
}

export function writeSparkRulesFile({ baselinePath, outPath }) {
  const resolvedBaseline = path.resolve(baselinePath);
  const safeOut = assertSafeOutputPath(outPath, resolvedBaseline);
  const baselineStat = fs.statSync(resolvedBaseline);
  if (!baselineStat.isFile()) {
    throw new Error(`Baseline rules path is not a regular file: ${resolvedBaseline}`);
  }
  const baselineSource = fs.readFileSync(resolvedBaseline, 'utf8');
  const sparkRules = buildSparkRulesFromSource(baselineSource);
  fs.writeFileSync(safeOut, sparkRules, { encoding: 'utf8', flag: 'wx' });
  return { outPath: safeOut, bytes: Buffer.byteLength(sparkRules, 'utf8') };
}

function parseCliArgs(argv) {
  const defaultBaseline = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'firestore.rules'
  );
  let baselinePath = defaultBaseline;
  let baselineSeen = false;
  let outPath = null;
  let outSeen = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') {
      if (outSeen) throw new Error('Duplicate --out flag.');
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing file path after --out.');
      }
      outPath = next;
      outSeen = true;
      i += 1;
    } else if (arg === '--baseline') {
      if (baselineSeen) throw new Error('Duplicate --baseline flag.');
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing file path after --baseline.');
      }
      baselinePath = next;
      baselineSeen = true;
      i += 1;
    } else {
      throw new Error(`Unexpected argument: ${arg}. Usage: node scripts/buildSparkRules.mjs --out <new-file> [--baseline <rules-file>]`);
    }
  }

  if (!outPath) {
    throw new Error('Missing required --out <new-file> argument. Never overwrites baseline firestore.rules.');
  }

  return { baselinePath, outPath };
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  try {
    const { baselinePath, outPath } = parseCliArgs(process.argv.slice(2));
    const result = writeSparkRulesFile({ baselinePath, outPath });
    console.log(`Generated Spark rules (${result.bytes} bytes) at ${result.outPath}`);
  } catch (err) {
    console.error(`Spark rules generation failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
