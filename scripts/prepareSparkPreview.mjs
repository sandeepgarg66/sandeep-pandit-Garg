import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const EXPECTED_PROJECT_ID = 'sanskar-x-narutoquiz';
export const EXPECTED_AUTH_DOMAIN = 'sanskar-x-narutoquiz.firebaseapp.com';
export const EXPECTED_DATABASE_ID = '(default)';
export const EXPECTED_BRANCH_REF = 'codex/spark-exam-preview';
export const EXPECTED_PRODUCTION_BRANCH_REF = 'main';
export const EXPECTED_PRODUCTION_PROJECT_NUMBER = '302543917359';
export const EXPECTED_VERCEL_PROJECT_ID = 'prj_AH8u34GyKCYNPuaZk06cGWzosGx7';
export const CONFIG_FILE_NAME = 'firebase-applet-config.json';

const VERCEL_EPHEMERAL_ROOT_PATTERN = /^\/vercel\/path[0-9]+$/;
const NUMERIC_PROJECT_NUMBER_PATTERN = /^[1-9][0-9]{5,19}$/;

const SPARK_SIGNAL_ENV_VARS = Object.freeze([
  'QUIZ_SPARK_PREVIEW',
  'SPARK_WEB_CONFIG_JSON',
  'SPARK_GCP_PROJECT_NUMBER'
]);

const SPARK_PRODUCTION_FLAG = 'QUIZ_SPARK_PRODUCTION';
const SPARK_PREVIEW_FLAG = 'QUIZ_SPARK_PREVIEW';

const KNOWN_BASELINE_PROJECT_ID = 'strange-world-2lkcn';
const KNOWN_BASELINE_AUTH_DOMAIN = 'strange-world-2lkcn.firebaseapp.com';
const KNOWN_BASELINE_DATABASE_ID = 'ai-studio-sandeeppanditgar-abad322c-f12b-43dc-8a17-314a7962941a';

const MAX_ENV_JSON_BYTES = 16 * 1024;
const MAX_EXISTING_CONFIG_BYTES = 64 * 1024;

const REQUIRED_INPUT_KEYS = Object.freeze([
  'projectId',
  'apiKey',
  'authDomain',
  'messagingSenderId',
  'appId'
]);

const ALLOWED_INPUT_KEYS = new Set([
  ...REQUIRED_INPUT_KEYS,
  'storageBucket'
]);

const ALLOWED_SPARK_EXISTING_KEYS = new Set([
  ...ALLOWED_INPUT_KEYS,
  'firestoreDatabaseId'
]);

const KNOWN_BASELINE_EXISTING_KEYS = new Set([
  'projectId',
  'appId',
  'apiKey',
  'authDomain',
  'firestoreDatabaseId',
  'storageBucket',
  'messagingSenderId',
  'measurementId',
  'oAuthClientId',
  'recaptchaSiteKey'
]);

const FORBIDDEN_KEY_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

const EMULATOR_ENV_VARS = Object.freeze([
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_EMULATOR_HUB',
  'FIREBASE_STORAGE_EMULATOR_HOST',
  'FIREBASE_DATABASE_EMULATOR_HOST',
  'PUBSUB_EMULATOR_HOST'
]);

const PROJECT_OVERRIDE_ENV_VARS = Object.freeze([
  'GCLOUD_PROJECT',
  'GOOGLE_CLOUD_PROJECT',
  'FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_PROJECT_ID'
]);

const DATABASE_OVERRIDE_ENV_VARS = Object.freeze([
  'FIRESTORE_DATABASE_ID',
  'FIREBASE_DATABASE_ID',
  'VITE_FIRESTORE_DATABASE_ID',
  'VITE_FIREBASE_DATABASE_ID'
]);

const CREDENTIAL_OVERRIDE_ENV_VARS = Object.freeze([
  'GOOGLE_APPLICATION_CREDENTIALS',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'FIREBASE_PRIVATE_KEY',
  'FIREBASE_CLIENT_EMAIL',
  'GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES',
  'GOOGLE_IMPERSONATE_SERVICE_ACCOUNT',
  'FIREBASE_CONFIG'
]);

const ENDPOINT_OVERRIDE_ENV_VARS = Object.freeze([
  'FIRESTORE_API_ENDPOINT',
  'GOOGLE_API_ENDPOINT',
  'CLOUDSDK_API_ENDPOINT_OVERRIDES_FIRESTORE',
  'CLOUDSDK_AUTH_TOKEN_FILE_PATH',
  'STS_ENDPOINT',
  'GOOGLE_STS_URL',
  'IAM_CREDENTIALS_ENDPOINT'
]);

const ALLOWED_STORAGE_BUCKETS = new Set([
  `${EXPECTED_PROJECT_ID}.firebasestorage.app`,
  `${EXPECTED_PROJECT_ID}.appspot.com`
]);

const API_KEY_PATTERN = /^AIza[0-9A-Za-z_-]{35}$/;
const SENDER_ID_PATTERN = /^[0-9]{6,20}$/;
const APP_ID_PATTERN = /^1:([0-9]{6,20}):web:[0-9a-f]{16,32}$/;

const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;

/**
 * Strictly parses a flat JSON object whose values are all strings.
 * Rejects duplicate keys (including unicode-escaped duplicates), prototype
 * pollution keys, nested objects/arrays, non-string values, trailing tokens,
 * and NUL bytes without echoing untrusted content in error messages.
 */
/**
 * @param {unknown} raw
 * @param {string} errorLabel
 * @returns {Record<string, string>}
 */
function parseStrictFlatJsonObject(raw, errorLabel) {
  if (typeof raw !== 'string') {
    throw new Error(`${errorLabel} must be a JSON string.`);
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_ENV_JSON_BYTES) {
    throw new Error(`${errorLabel} exceeds the maximum allowed size.`);
  }
  if (raw.includes('\u0000')) {
    throw new Error(`${errorLabel} contains invalid control characters.`);
  }

  const text = raw;
  let index = 0;
  const len = text.length;

  function skipWhitespace() {
    while (index < len) {
      const ch = text.charCodeAt(index);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        index += 1;
      } else {
        break;
      }
    }
  }

  function readJsonString() {
    if (text.charCodeAt(index) !== 0x22) {
      throw new Error(`${errorLabel} must contain only string keys and string values.`);
    }
    const start = index;
    index += 1;
    while (index < len) {
      const ch = text.charCodeAt(index);
      if (ch < 0x20) {
        throw new Error(`${errorLabel} contains invalid control characters.`);
      }
      if (ch === 0x5c) {
        index += 2;
        continue;
      }
      if (ch === 0x22) {
        index += 1;
        const token = text.slice(start, index);
        try {
          const parsed = JSON.parse(token);
          if (typeof parsed !== 'string') {
            throw new Error(`${errorLabel} must contain only string keys and string values.`);
          }
          return parsed;
        } catch {
          throw new Error(`${errorLabel} contains invalid JSON.`);
        }
      }
      index += 1;
    }
    throw new Error(`${errorLabel} contains invalid JSON.`);
  }

  const result = Object.create(null);

  skipWhitespace();
  if (index >= len || text.charCodeAt(index) !== 0x7b) {
    throw new Error(`${errorLabel} must be a JSON object.`);
  }
  index += 1;
  skipWhitespace();

  if (index < len && text.charCodeAt(index) === 0x7d) {
    index += 1;
    skipWhitespace();
    if (index !== len) {
      throw new Error(`${errorLabel} contains invalid JSON.`);
    }
    return result;
  }

  while (true) {
    skipWhitespace();
    const key = readJsonString();
    if (FORBIDDEN_KEY_NAMES.has(key)) {
      throw new Error(`${errorLabel} contains forbidden fields.`);
    }
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new Error(`${errorLabel} contains duplicate fields.`);
    }

    skipWhitespace();
    if (index >= len || text.charCodeAt(index) !== 0x3a) {
      throw new Error(`${errorLabel} contains invalid JSON.`);
    }
    index += 1;
    skipWhitespace();

    const value = readJsonString();
    Object.defineProperty(result, key, {
      value,
      enumerable: true,
      writable: false,
      configurable: false
    });

    skipWhitespace();
    if (index >= len) {
      throw new Error(`${errorLabel} contains invalid JSON.`);
    }
    const separator = text.charCodeAt(index);
    if (separator === 0x2c) {
      index += 1;
      continue;
    }
    if (separator === 0x7d) {
      index += 1;
      break;
    }
    throw new Error(`${errorLabel} contains invalid JSON.`);
  }

  skipWhitespace();
  if (index !== len) {
    throw new Error(`${errorLabel} contains invalid JSON.`);
  }

  return result;
}

/** @param {Record<string, string>} obj */
function getOwnStringKeys(obj) {
  return Object.getOwnPropertyNames(obj);
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} key
 */
function hasNonEmptyEnvValue(env, key) {
  const value = env?.[key];
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Returns true when QUIZ_SPARK_PRODUCTION is present and non-empty.
 * @param {Record<string, string | undefined>} [env]
 */
export function hasSparkProductionSignal(env = process.env) {
  if (!env || typeof env !== 'object') {
    return false;
  }
  const value = env[SPARK_PRODUCTION_FLAG];
  return typeof value === 'string' && value.length > 0;
}

/**
 * Returns true when any Spark preview build signal env var is present and non-empty.
 * @param {Record<string, string | undefined>} [env]
 */
export function hasSparkPreviewSignal(env = process.env) {
  if (!env || typeof env !== 'object') {
    return false;
  }
  return SPARK_SIGNAL_ENV_VARS.some(key => {
    const value = env[key];
    return typeof value === 'string' && value.length > 0;
  });
}

/**
 * Returns true when any Spark preview or production signal env var is present and non-empty.
 * @param {Record<string, string | undefined>} [env]
 */
export function hasAnySparkSignal(env = process.env) {
  return hasSparkPreviewSignal(env) || hasSparkProductionSignal(env);
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} label
 */
function assertNoMixedSparkModeFlags(env, label) {
  const previewVal = env[SPARK_PREVIEW_FLAG];
  const productionVal = env[SPARK_PRODUCTION_FLAG];
  const previewPresent = typeof previewVal === 'string' && previewVal.length > 0;
  const productionPresent = typeof productionVal === 'string' && productionVal.length > 0;
  if (previewPresent && productionPresent) {
    throw new Error(`${label} refuses mixed QUIZ_SPARK_PREVIEW and QUIZ_SPARK_PRODUCTION flags.`);
  }
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} label
 */
function assertSharedSparkSafetyGuards(env, label) {
  for (const key of EMULATOR_ENV_VARS) {
    if (hasNonEmptyEnvValue(env, key)) {
      throw new Error(`${label} refuses emulator environment settings.`);
    }
  }

  for (const key of CREDENTIAL_OVERRIDE_ENV_VARS) {
    if (hasNonEmptyEnvValue(env, key)) {
      throw new Error(`${label} refuses credential override environment settings.`);
    }
  }

  for (const key of ENDPOINT_OVERRIDE_ENV_VARS) {
    if (hasNonEmptyEnvValue(env, key)) {
      throw new Error(`${label} refuses endpoint override environment settings.`);
    }
  }

  if (
    hasNonEmptyEnvValue(env, 'GOOGLE_CLOUD_UNIVERSE_DOMAIN') &&
    env.GOOGLE_CLOUD_UNIVERSE_DOMAIN !== 'googleapis.com'
  ) {
    throw new Error(`${label} refuses universe domain overrides.`);
  }

  for (const key of PROJECT_OVERRIDE_ENV_VARS) {
    if (hasNonEmptyEnvValue(env, key) && env[key] !== EXPECTED_PROJECT_ID) {
      throw new Error(`${label} detected a mismatched project environment variable.`);
    }
  }

  for (const key of DATABASE_OVERRIDE_ENV_VARS) {
    if (hasNonEmptyEnvValue(env, key) && env[key] !== EXPECTED_DATABASE_ID) {
      throw new Error(`${label} refuses named database environment overrides.`);
    }
  }

  if (typeof env.SPARK_WEB_CONFIG_JSON !== 'string' || env.SPARK_WEB_CONFIG_JSON.trim().length === 0) {
    throw new Error(`${label} requires SPARK_WEB_CONFIG_JSON.`);
  }
}

/**
 * Verifies that execution is explicitly opted in to the isolated
 * Vercel preview build for the Spark preview branch and free of
 * conflicting emulator, credential, endpoint, project, or database settings.
 * @param {Record<string, string | undefined>} [env]
 */
export function assertSparkPreviewEnvironment(env = process.env) {
  if (!env || typeof env !== 'object') {
    throw new Error('Preview environment configuration is missing.');
  }

  assertNoMixedSparkModeFlags(env, 'Spark preview preparation');
  if (hasSparkProductionSignal(env)) {
    throw new Error('Spark production mode is not permitted in file-writing preview preparation.');
  }

  if (env.VERCEL !== '1') {
    throw new Error('Spark preview preparation requires VERCEL=1.');
  }
  if (env.VERCEL_ENV !== 'preview') {
    throw new Error('Spark preview preparation requires VERCEL_ENV=preview.');
  }
  if (env.VERCEL_GIT_COMMIT_REF !== EXPECTED_BRANCH_REF) {
    throw new Error('Spark preview preparation requires the dedicated Spark preview branch.');
  }
  if (env.VERCEL_PROJECT_ID !== EXPECTED_VERCEL_PROJECT_ID) {
    throw new Error('Spark preview preparation requires the designated Vercel project ID.');
  }
  if (env.QUIZ_SPARK_PREVIEW !== '1') {
    throw new Error('Spark preview preparation requires QUIZ_SPARK_PREVIEW=1.');
  }

  const projectNumber =
    typeof env.SPARK_GCP_PROJECT_NUMBER === 'string' ? env.SPARK_GCP_PROJECT_NUMBER : '';
  if (!NUMERIC_PROJECT_NUMBER_PATTERN.test(projectNumber)) {
    throw new Error('Spark preview preparation requires a numeric SPARK_GCP_PROJECT_NUMBER.');
  }

  assertSharedSparkSafetyGuards(env, 'Spark preview preparation');
}

/**
 * Verifies that execution is explicitly opted in to the isolated
 * Vercel production build for sanskar-x-narutoquiz (in-memory only).
 * @param {Record<string, string | undefined>} [env]
 */
export function assertSparkProductionEnvironment(env = process.env) {
  if (!env || typeof env !== 'object') {
    throw new Error('Production environment configuration is missing.');
  }

  assertNoMixedSparkModeFlags(env, 'Spark production validation');

  if (env.VERCEL !== '1') {
    throw new Error('Spark production validation requires VERCEL=1.');
  }
  if (env.VERCEL_ENV !== 'production') {
    throw new Error('Spark production validation requires VERCEL_ENV=production.');
  }
  if (env.VERCEL_GIT_COMMIT_REF !== EXPECTED_PRODUCTION_BRANCH_REF) {
    throw new Error('Spark production validation requires the main branch.');
  }
  if (env.VERCEL_PROJECT_ID !== EXPECTED_VERCEL_PROJECT_ID) {
    throw new Error('Spark production validation requires the designated Vercel project ID.');
  }
  if (env.QUIZ_SPARK_PRODUCTION !== '1') {
    throw new Error('Spark production validation requires QUIZ_SPARK_PRODUCTION=1.');
  }
  if (env.SPARK_GCP_PROJECT_NUMBER !== EXPECTED_PRODUCTION_PROJECT_NUMBER) {
    throw new Error('Spark production validation requires the exact Spark production SPARK_GCP_PROJECT_NUMBER.');
  }

  assertSharedSparkSafetyGuards(env, 'Spark production validation');
}

/**
 * Validates SPARK_WEB_CONFIG_JSON and returns a sanitized Firebase applet
 * configuration targeting sanskar-x-narutoquiz and the (default) database.
 * @param {unknown} rawConfigJson
 * @param {{ expectedProjectNumber?: string }} [options]
 * @returns {{ projectId: string; appId: string; apiKey: string; authDomain: string; firestoreDatabaseId: string; messagingSenderId: string; storageBucket?: string }}
 */
export function parseAndSanitizeSparkWebConfig(rawConfigJson, options = {}) {
  const parsed = parseStrictFlatJsonObject(rawConfigJson, 'SPARK_WEB_CONFIG_JSON');
  const keys = getOwnStringKeys(parsed);

  for (const key of keys) {
    if (!ALLOWED_INPUT_KEYS.has(key)) {
      throw new Error('SPARK_WEB_CONFIG_JSON contains unexpected fields.');
    }
  }

  for (const key of REQUIRED_INPUT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(parsed, key)) {
      throw new Error('SPARK_WEB_CONFIG_JSON is missing required Firebase Web config fields.');
    }
    const val = parsed[key];
    if (typeof val !== 'string' || val.length === 0 || val.trim() !== val) {
      throw new Error('SPARK_WEB_CONFIG_JSON contains empty or whitespace-padded required fields.');
    }
  }

  if (parsed.projectId !== EXPECTED_PROJECT_ID) {
    throw new Error('SPARK_WEB_CONFIG_JSON projectId must match the isolated Spark project.');
  }

  if (parsed.authDomain !== EXPECTED_AUTH_DOMAIN) {
    throw new Error('SPARK_WEB_CONFIG_JSON authDomain must match the isolated Spark project.');
  }

  if (!API_KEY_PATTERN.test(parsed.apiKey)) {
    throw new Error('SPARK_WEB_CONFIG_JSON apiKey format is invalid.');
  }

  if (!SENDER_ID_PATTERN.test(parsed.messagingSenderId)) {
    throw new Error('SPARK_WEB_CONFIG_JSON messagingSenderId format is invalid.');
  }

  const appIdMatch = APP_ID_PATTERN.exec(parsed.appId);
  if (!appIdMatch) {
    throw new Error('SPARK_WEB_CONFIG_JSON appId format is invalid.');
  }
  if (appIdMatch[1] !== parsed.messagingSenderId) {
    throw new Error('SPARK_WEB_CONFIG_JSON appId does not match messagingSenderId.');
  }

  if (
    typeof options.expectedProjectNumber === 'string' &&
    options.expectedProjectNumber.length > 0 &&
    parsed.messagingSenderId !== options.expectedProjectNumber
  ) {
    throw new Error('SPARK_GCP_PROJECT_NUMBER must match SPARK_WEB_CONFIG_JSON messagingSenderId.');
  }

  /** @type {{ projectId: string; appId: string; apiKey: string; authDomain: string; firestoreDatabaseId: string; messagingSenderId: string; storageBucket?: string }} */
  const sanitized = {
    projectId: EXPECTED_PROJECT_ID,
    appId: parsed.appId,
    apiKey: parsed.apiKey,
    authDomain: EXPECTED_AUTH_DOMAIN,
    firestoreDatabaseId: EXPECTED_DATABASE_ID,
    messagingSenderId: parsed.messagingSenderId
  };

  if (Object.prototype.hasOwnProperty.call(parsed, 'storageBucket')) {
    if (!ALLOWED_STORAGE_BUCKETS.has(parsed.storageBucket)) {
      throw new Error('SPARK_WEB_CONFIG_JSON storageBucket does not match the isolated Spark project.');
    }
    sanitized.storageBucket = parsed.storageBucket;
  }

  return sanitized;
}

/**
 * Validates that targetDir is not inside a git worktree, allowing ONLY an
 * actual Vercel ephemeral Linux build root (/vercel/path<N>) with matching
 * realpath, all Spark preview gates validated, a plain non-symlinked .git
 * directory at root (never a linked worktree file), and no .git in any ancestor.
 * @param {{
 *   resolvedTarget: string;
 *   realTargetDir: string;
 *   env: Record<string, string | undefined>;
 *   platform?: NodeJS.Platform;
 *   lstatSync?: (filePath: string) => { isSymbolicLink: () => boolean; isDirectory: () => boolean };
 * }} params
 */
export function assertNotInsideGitWorktree({
  resolvedTarget,
  realTargetDir,
  env,
  platform = process.platform,
  lstatSync = fs.lstatSync
}) {
  const hasValidatedPreviewGates = (() => {
    try {
      assertSparkPreviewEnvironment(env);
      return true;
    } catch {
      return false;
    }
  })();

  const isVercelEphemeralBuildRoot =
    platform === 'linux' &&
    hasValidatedPreviewGates &&
    VERCEL_EPHEMERAL_ROOT_PATTERN.test(resolvedTarget) &&
    realTargetDir === resolvedTarget;

  const pathOps = platform === 'win32' ? path.win32 : path.posix;
  let current = realTargetDir;
  let isRoot = true;

  while (true) {
    const gitEntryPath = pathOps.join(current, '.git');
    let gitStat = null;
    try {
      gitStat = lstatSync(gitEntryPath);
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw new Error('Unable to verify target directory is outside a git worktree.');
      }
    }

    if (gitStat !== null) {
      const allowedPlainRootGitDir =
        isRoot &&
        isVercelEphemeralBuildRoot &&
        !gitStat.isSymbolicLink() &&
        gitStat.isDirectory();

      if (!allowedPlainRootGitDir) {
        throw new Error('Refusing to run Spark preview preparation inside a git worktree.');
      }
    }

    const parent = pathOps.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
    isRoot = false;
  }
}

/**
 * @param {unknown} targetDir
 * @param {Record<string, string | undefined>} env
 */
function resolveSafeTargetDirectory(targetDir, env) {
  if (typeof targetDir !== 'string' || targetDir.trim().length === 0) {
    throw new Error('Target directory is required.');
  }

  const resolvedTarget = path.resolve(targetDir);
  let targetStat;
  try {
    targetStat = fs.lstatSync(resolvedTarget);
  } catch {
    throw new Error('Target directory does not exist or cannot be inspected.');
  }

  if (targetStat.isSymbolicLink()) {
    throw new Error('Refusing to write to a symlinked target directory.');
  }
  if (!targetStat.isDirectory()) {
    throw new Error('Target path must be a directory.');
  }

  const realTargetDir = fs.realpathSync(resolvedTarget);
  assertNotInsideGitWorktree({ resolvedTarget, realTargetDir, env });
  return realTargetDir;
}

/** @param {string} configPath */
function assertRecognizedExistingConfig(configPath) {
  let stat;
  try {
    stat = fs.lstatSync(configPath);
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
    if (code === 'ENOENT') {
      return;
    }
    throw new Error('Unable to inspect existing firebase-applet-config.json.');
  }

  if (stat.isSymbolicLink()) {
    throw new Error('Refusing to overwrite symlinked firebase-applet-config.json.');
  }
  if (!stat.isFile()) {
    throw new Error('Refusing to overwrite non-file firebase-applet-config.json.');
  }
  if (stat.nlink > 1) {
    throw new Error('Refusing to overwrite hard-linked firebase-applet-config.json.');
  }
  if (stat.size > MAX_EXISTING_CONFIG_BYTES) {
    throw new Error('Refusing to overwrite unrecognized existing firebase-applet-config.json.');
  }

  let fd;
  let existingRaw;
  try {
    fd = fs.openSync(configPath, fs.constants.O_RDONLY | O_NOFOLLOW);
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile() || fdStat.nlink > 1 || fdStat.size > MAX_EXISTING_CONFIG_BYTES) {
      throw new Error('Refusing to overwrite unsafe existing firebase-applet-config.json.');
    }
    existingRaw = fs.readFileSync(fd, 'utf8');
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Refusing to overwrite')) {
      throw err;
    }
    throw new Error('Refusing to overwrite unreadable or symlinked firebase-applet-config.json.');
  } finally {
    if (typeof fd === 'number') {
      fs.closeSync(fd);
    }
  }

  let existing;
  try {
    existing = parseStrictFlatJsonObject(existingRaw, 'Existing firebase-applet-config.json');
  } catch {
    throw new Error('Refusing to overwrite unrecognized existing firebase-applet-config.json.');
  }

  const keys = getOwnStringKeys(existing);

  const isKnownBaseline =
    existing.projectId === KNOWN_BASELINE_PROJECT_ID &&
    existing.firestoreDatabaseId === KNOWN_BASELINE_DATABASE_ID &&
    existing.authDomain === KNOWN_BASELINE_AUTH_DOMAIN &&
    keys.every(key => KNOWN_BASELINE_EXISTING_KEYS.has(key));

  const isPreparedSpark =
    existing.projectId === EXPECTED_PROJECT_ID &&
    existing.firestoreDatabaseId === EXPECTED_DATABASE_ID &&
    existing.authDomain === EXPECTED_AUTH_DOMAIN &&
    keys.every(key => ALLOWED_SPARK_EXISTING_KEYS.has(key));

  if (!isKnownBaseline && !isPreparedSpark) {
    throw new Error('Refusing to overwrite unrecognized existing firebase-applet-config.json.');
  }
}

/**
 * @param {string} realTargetDir
 * @param {string} configPath
 * @param {{ projectId: string; appId: string; apiKey: string; authDomain: string; firestoreDatabaseId: string; messagingSenderId: string; storageBucket?: string }} sanitized
 */
function writeSanitizedConfigAtomically(realTargetDir, configPath, sanitized) {
  const payload = `${JSON.stringify(sanitized, null, 2)}\n`;
  const tempFileName = `.firebase-applet-config.spark.${crypto.randomBytes(12).toString('hex')}.tmp`;
  const tempPath = path.resolve(realTargetDir, tempFileName);

  if (!tempPath.startsWith(realTargetDir + path.sep)) {
    throw new Error('Temporary config path escaped target directory.');
  }

  let fd;
  let tempCreated = false;
  try {
    fd = fs.openSync(
      tempPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW,
      0o644
    );
    tempCreated = true;
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    // Re-check destination immediately before atomic replacement.
    assertRecognizedExistingConfig(configPath);
    fs.renameSync(tempPath, configPath);
    tempCreated = false;
  } finally {
    if (typeof fd === 'number') {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors during cleanup.
      }
    }
    if (tempCreated) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup errors if temp file was already removed.
      }
    }
  }
}

/**
 * Prepares an isolated Spark preview firebase-applet-config.json inside an
 * ephemeral checkout directory after strict environment and config validation.
 * Leaves any pre-existing file untouched on failure.
 * @param {{ targetDir?: string; env?: Record<string, string | undefined> }} [options]
 */
export function prepareSparkPreview({ targetDir, env = process.env } = {}) {
  assertSparkPreviewEnvironment(env);
  const sanitized = parseAndSanitizeSparkWebConfig(env.SPARK_WEB_CONFIG_JSON, {
    expectedProjectNumber: env.SPARK_GCP_PROJECT_NUMBER
  });
  const realTargetDir = resolveSafeTargetDirectory(targetDir, env);

  const configPath = path.resolve(realTargetDir, CONFIG_FILE_NAME);
  if (!configPath.startsWith(realTargetDir + path.sep)) {
    throw new Error('Target config path escaped target directory.');
  }

  assertRecognizedExistingConfig(configPath);
  writeSanitizedConfigAtomically(realTargetDir, configPath, sanitized);

  return {
    configPath,
    projectId: sanitized.projectId,
    firestoreDatabaseId: sanitized.firestoreDatabaseId
  };
}

/**
 * Pure in-memory build opt-in entry point: returns { mode: 'noop', target: null, config: null }
 * when no Spark signal env var is present, and otherwise enforces the full
 * Spark preview OR production environment gate (never mixed) and strict web config
 * sanitizer without reading or writing any files on disk.
 * @param {Record<string, string | undefined>} [env]
 * @returns {
 *   | { mode: 'noop'; target: null; config: null }
 *   | { mode: 'spark'; target: 'preview' | 'production'; config: Readonly<{ projectId: string; appId: string; apiKey: string; authDomain: string; firestoreDatabaseId: string; messagingSenderId: string; storageBucket?: string }> }
 * }
 */
export function resolveSparkPreviewConfigIfRequested(env = process.env) {
  if (!hasAnySparkSignal(env)) {
    return { mode: 'noop', target: null, config: null };
  }
  assertNoMixedSparkModeFlags(env, 'Spark configuration validation');

  if (hasSparkProductionSignal(env)) {
    assertSparkProductionEnvironment(env);
    const sanitized = parseAndSanitizeSparkWebConfig(env.SPARK_WEB_CONFIG_JSON, {
      expectedProjectNumber: EXPECTED_PRODUCTION_PROJECT_NUMBER
    });
    return { mode: 'spark', target: 'production', config: Object.freeze(sanitized) };
  }

  assertSparkPreviewEnvironment(env);
  const sanitized = parseAndSanitizeSparkWebConfig(env.SPARK_WEB_CONFIG_JSON, {
    expectedProjectNumber: env.SPARK_GCP_PROJECT_NUMBER
  });
  return { mode: 'spark', target: 'preview', config: Object.freeze(sanitized) };
}

/**
 * Build-only opt-in entry point: returns { mode: 'noop' } without touching disk
 * when no Spark signal env var is present, refuses production signals unconditionally,
 * and otherwise enforces the full Spark preview preparation contract.
 * @param {{ targetDir?: string; env?: Record<string, string | undefined> }} [options]
 */
export function prepareSparkPreviewIfRequested({ targetDir, env = process.env } = {}) {
  if (hasSparkProductionSignal(env)) {
    throw new Error('Spark production mode is not permitted in file-writing preview preparation.');
  }
  if (!hasSparkPreviewSignal(env)) {
    return { mode: /** @type {const} */ ('noop') };
  }
  const prepared = prepareSparkPreview({ targetDir, env });
  return { mode: /** @type {const} */ ('prepared'), ...prepared };
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  try {
    const args = process.argv.slice(2);
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

    if (args.length === 1 && args[0] === '--validate') {
      const outcome = resolveSparkPreviewConfigIfRequested(process.env);
      if (outcome.mode === 'spark') {
        process.stdout.write(
          `Validated isolated Spark ${outcome.target} config in memory for project ${outcome.config.projectId} using database ${outcome.config.firestoreDatabaseId}.\n`
        );
      }
    } else if (args.length === 1 && args[0] === '--build') {
      const outcome = prepareSparkPreviewIfRequested({ targetDir: repoRoot, env: process.env });
      if (outcome.mode === 'prepared') {
        process.stdout.write(
          `Prepared isolated Spark preview config for project ${outcome.projectId} using database ${outcome.firestoreDatabaseId}.\n`
        );
      }
    } else if (args.length === 0) {
      const result = prepareSparkPreview({ targetDir: repoRoot, env: process.env });
      process.stdout.write(
        `Prepared isolated Spark preview config for project ${result.projectId} using database ${result.firestoreDatabaseId}.\n`
      );
    } else {
      throw new Error('prepareSparkPreview accepts only no arguments, --build, or --validate.');
    }
  } catch (err) {
    const safeMessage =
      err instanceof Error && err.message
        ? err.message
        : 'Spark preview preparation failed.';
    process.stderr.write(`Spark preview preparation failed: ${safeMessage}\n`);
    process.exitCode = 1;
  }
}
