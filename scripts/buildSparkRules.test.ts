import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  GOOGLE_SIGN_IN_PROVIDER_CHECK,
  LEGACY_ROOT_OWNER_EMAIL,
  SPARK_BOOTSTRAP_OWNER_EMAIL,
  buildSparkRulesFromSource,
  writeSparkRulesFile
} from './buildSparkRules.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const BASELINE_RULES_PATH = path.join(REPO_ROOT, 'firestore.rules');
const GENERATOR_SCRIPT = path.join(REPO_ROOT, 'scripts', 'buildSparkRules.mjs');

function countOccurrences(text: string, needle: string): number {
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

function rulesBodyOnly(text: string): string {
  return text
    .split(/\r?\n/)
    .filter(line => !line.startsWith('//'))
    .join('\n');
}

test('buildSparkRulesFromSource replaces all 3 legacy owner sites and enforces Google provider', () => {
  const baseline = fs.readFileSync(BASELINE_RULES_PATH, 'utf8');
  assert.equal(countOccurrences(baseline, LEGACY_ROOT_OWNER_EMAIL), 3);

  const generated = buildSparkRulesFromSource(baseline);
  const body = rulesBodyOnly(generated);

  assert.equal(countOccurrences(generated.toLowerCase(), LEGACY_ROOT_OWNER_EMAIL.toLowerCase()), 0);
  assert.equal(countOccurrences(body, SPARK_BOOTSTRAP_OWNER_EMAIL), 3);
  assert.equal(countOccurrences(body, GOOGLE_SIGN_IN_PROVIDER_CHECK), 1);

  assert.match(
    generated,
    new RegExp(
      `function isOwnerEmailToken\\(\\) \\{\\r?\\n\\s+return request\\.auth\\.token\\.get\\('email', ''\\) == "${SPARK_BOOTSTRAP_OWNER_EMAIL.replace('.', '\\.')}" &&\\r?\\n\\s+request\\.auth\\.token\\.get\\('email_verified', false\\) == true &&\\r?\\n\\s+request\\.auth\\.token\\.get\\('firebase', \\{\\}\\)\\.get\\('sign_in_provider', ''\\) == 'google\\.com';`
    )
  );
  assert.match(
    generated,
    new RegExp(`isAdmin\\(\\) &&\\r?\\n\\s+\\(!\\('email' in existing\\(\\)\\) \\|\\| existing\\(\\)\\.email != "${SPARK_BOOTSTRAP_OWNER_EMAIL.replace('.', '\\.')}"\\)`)
  );
  assert.match(
    generated,
    new RegExp(`userId != request\\.auth\\.uid &&\\r?\\n\\s+\\(!\\('email' in existing\\(\\)\\) \\|\\| existing\\(\\)\\.email != "${SPARK_BOOTSTRAP_OWNER_EMAIL.replace('.', '\\.')}"\\)`)
  );

  // Header documents assumptions
  assert.match(generated, /sanskar-x-narutoquiz/);
  assert.match(generated, /\(default\)/);
  assert.match(generated, /Assumptions:/);
});

test('buildSparkRulesFromSource fails closed on missing, extra, or altered owner occurrences', () => {
  const baseline = fs.readFileSync(BASELINE_RULES_PATH, 'utf8');

  // Extra 4th occurrence
  assert.throws(
    () => buildSparkRulesFromSource(`${baseline}\n// extra ${LEGACY_ROOT_OWNER_EMAIL}\n`),
    /Expected exactly 3/
  );

  // Case-variant extra occurrence
  assert.throws(
    () => buildSparkRulesFromSource(`${baseline}\n// extra ${LEGACY_ROOT_OWNER_EMAIL.toUpperCase()}\n`),
    /Expected exactly 3/
  );

  // Missing 1 occurrence
  const missingOne = baseline.replace(LEGACY_ROOT_OWNER_EMAIL, 'someoneelse@example.com');
  assert.throws(() => buildSparkRulesFromSource(missingOne), /Expected exactly 3/);

  // Altered structure (still 3 occurrences, wrong context)
  const alteredContext = baseline.replace(
    `request.auth.token.get('email_verified', false) == true;`,
    `request.auth.token.get('email_verified', true) == true;`
  );
  assert.throws(() => buildSparkRulesFromSource(alteredContext), /isOwnerEmailToken/);

  // Baseline already containing Spark email
  const contaminated = baseline + `\n// ${SPARK_BOOTSTRAP_OWNER_EMAIL}\n`;
  assert.throws(() => buildSparkRulesFromSource(contaminated), /already contain/);

  // Empty source
  assert.throws(() => buildSparkRulesFromSource('   '), /non-empty/);
});

test('writeSparkRulesFile writes only to explicit new file and refuses overwrites, symlinks, dirs, and protected names', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-rules-test-'));
  try {
    const outFile = path.join(tmpDir, 'spark.firestore.rules');
    const result = writeSparkRulesFile({ baselinePath: BASELINE_RULES_PATH, outPath: outFile });
    assert.equal(result.outPath, path.resolve(outFile));
    assert.ok(result.bytes > 0);
    const written = fs.readFileSync(outFile, 'utf8');
    assert.equal(countOccurrences(written.toLowerCase(), LEGACY_ROOT_OWNER_EMAIL.toLowerCase()), 0);
    assert.equal(countOccurrences(rulesBodyOnly(written), SPARK_BOOTSTRAP_OWNER_EMAIL), 3);

    // Refuse overwrite of existing file
    assert.throws(
      () => writeSparkRulesFile({ baselinePath: BASELINE_RULES_PATH, outPath: outFile }),
      /Refusing to overwrite existing file/
    );

    // Refuse directory target
    const subDir = path.join(tmpDir, 'subdir');
    fs.mkdirSync(subDir);
    assert.throws(
      () => writeSparkRulesFile({ baselinePath: BASELINE_RULES_PATH, outPath: subDir }),
      /existing directory/
    );

    // Refuse protected names even when they do not exist in tmpDir
    for (const protectedName of [
      'firestore.rules',
      'FIRESTORE.RULES',
      'firebase.json',
      'firebase-applet-config.json',
      'DRAFT_firestore.rules'
    ]) {
      assert.throws(
        () =>
          writeSparkRulesFile({
            baselinePath: BASELINE_RULES_PATH,
            outPath: path.join(tmpDir, protectedName)
          }),
        /protected file name/
      );
    }

    // Refuse baseline path directly
    assert.throws(
      () =>
        writeSparkRulesFile({
          baselinePath: BASELINE_RULES_PATH,
          outPath: BASELINE_RULES_PATH
        }),
      /baseline rules file|protected file name/
    );

    // Refuse symlink target (skip gracefully only on Windows EPERM)
    const linkPath = path.join(tmpDir, 'link.rules');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outFile, linkPath);
      symlinkCreated = true;
    } catch (err) {
      if (!(process.platform === 'win32' && (err as NodeJS.ErrnoException)?.code === 'EPERM')) {
        throw err;
      }
    }
    if (symlinkCreated) {
      assert.throws(
        () => writeSparkRulesFile({ baselinePath: BASELINE_RULES_PATH, outPath: linkPath }),
        /symlink/
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildSparkRules.mjs CLI requires explicit --out and produces valid output', () => {
  assert.throws(
    () => execFileSync(process.execPath, [GENERATOR_SCRIPT], { stdio: 'pipe' }),
    (err: unknown) => {
      const stderr = String((err as { stderr?: Buffer })?.stderr || '');
      return /--out/.test(stderr);
    }
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-rules-cli-'));
  try {
    const outFile = path.join(tmpDir, 'generated.rules');
    execFileSync(process.execPath, [GENERATOR_SCRIPT, '--out', outFile], { stdio: 'pipe' });
    const content = fs.readFileSync(outFile, 'utf8');
    const body = rulesBodyOnly(content);
    assert.equal(countOccurrences(content.toLowerCase(), LEGACY_ROOT_OWNER_EMAIL.toLowerCase()), 0);
    assert.equal(countOccurrences(body, SPARK_BOOTSTRAP_OWNER_EMAIL), 3);
    assert.equal(countOccurrences(body, GOOGLE_SIGN_IN_PROVIDER_CHECK), 1);

    // Running CLI a second time against the same file must fail without overwriting
    assert.throws(
      () => execFileSync(process.execPath, [GENERATOR_SCRIPT, '--out', outFile], { stdio: 'pipe' }),
      (err: unknown) => {
        const stderr = String((err as { stderr?: Buffer })?.stderr || '');
        return /overwrite/i.test(stderr);
      }
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
