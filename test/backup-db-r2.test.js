import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, chmod } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = new URL('../scripts/backup-db-r2.sh', import.meta.url);
const script = await readFile(scriptPath, 'utf8');

test('R2 backup reads credentials only from environment and defaults to the private BF SHOES bucket', () => {
  assert.match(script, /R2_ACCOUNT_ID/);
  assert.match(script, /R2_ACCESS_KEY_ID/);
  assert.match(script, /R2_SECRET_ACCESS_KEY/);
  assert.match(script, /R2_BUCKET="\\$\\{R2_BUCKET:-bf-shoes-db-backups\\}"/);
  assert.match(script, /AWS_ACCESS_KEY_ID="\\$R2_ACCESS_KEY_ID"/);
  assert.match(script, /AWS_SECRET_ACCESS_KEY="\\$R2_SECRET_ACCESS_KEY"/);
  assert.match(script, /unset R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY/);
  assert.doesNotMatch(script, /set -x/);
  assert.doesNotMatch(script, /echo[^\\n]*AWS_SECRET_ACCESS_KEY/);
});

test('R2 backup uploads, checks remote size, downloads, verifies SHA-256 and checks archive structure', () => {
  assert.match(script, /aws s3 cp/);
  assert.match(script, /aws s3api head-object/);
  assert.match(script, /ContentLength/);
  assert.match(script, /sha256sum/);
  assert.match(script, /pg_restore --list/);
  assert.match(script, /R2 object size does not match/);
  assert.match(script, /Downloaded R2 backup SHA-256 does not match/);
});

test('R2 backup shell script passes bash syntax validation', () => {
  const result = spawnSync('bash', ['-n', fileURLToPath(scriptPath)], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || 'bash -n failed');
});

test('R2 backup round-trips a mock archive and retains the local verified dump', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bf-shoes-r2-test-'));
  try {
    const scriptsDir = join(root, 'scripts');
    const binDir = join(root, 'bin');
    const backupDir = join(root, 'backups');
    const remoteFile = join(root, 'mock-r2-object.dump');
    await mkdir(scriptsDir, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await writeFile(join(scriptsDir, 'backup-db-r2.sh'), script);
    const fakeBackup = [
      '#!/usr/bin/env bash',
      'set -Eeuo pipefail',
      'mkdir -p "$BACKUP_DIR"',
      'printf "BF SHOES test backup archive\\\\n" > "$BACKUP_DIR/bf-shoes-20261130T104200Z.dump"',
      'chmod 600 "$BACKUP_DIR/bf-shoes-20261130T104200Z.dump"'
    ].join('\\n');
    const fakePgRestore = [
      '#!/usr/bin/env bash',
      'set -Eeuo pipefail',
      '[[ "$1" == "--list" && -s "$2" ]]'
    ].join('\\n');
    const fakeAws = [
      '#!/usr/bin/env bash',
      'set -Eeuo pipefail',
      'if [[ "$1" == "s3" && "$2" == "cp" ]]; then',
      '  if [[ "$3" == s3://* ]]; then cp "$MOCK_R2_OBJECT" "$4"; else cp "$3" "$MOCK_R2_OBJECT"; fi',
      'elif [[ "$1" == "s3api" && "$2" == "head-object" ]]; then',
      '  wc -c < "$MOCK_R2_OBJECT" | tr -d "[:space:]"',
      'else',
      '  echo "unexpected aws invocation" >&2; exit 2',
      'fi'
    ].join('\\n');
    await writeFile(join(scriptsDir, 'backup-db.sh'), fakeBackup);
    await writeFile(join(binDir, 'pg_restore'), fakePgRestore);
    await writeFile(join(binDir, 'aws'), fakeAws);
    await chmod(join(scriptsDir, 'backup-db-r2.sh'), 0o700);
    await chmod(join(scriptsDir, 'backup-db.sh'), 0o700);
    await chmod(join(binDir, 'pg_restore'), 0o700);
    await chmod(join(binDir, 'aws'), 0o700);
    const env = {
      ...process.env,
      PATH: `${binDir}${delimiter}${process.env.PATH}`,
      HOME: root,
      BACKUP_DIR: backupDir,
      DATABASE_URL: 'postgresql://test-user:test-password@db.invalid:5432/test-db',
      R2_ACCOUNT_ID: 'a'.repeat(32),
      R2_ACCESS_KEY_ID: 'test-access-key',
      R2_SECRET_ACCESS_KEY: 'test-secret-key',
      MOCK_R2_OBJECT: remoteFile
    };
    const result = spawnSync('bash', [join(scriptsDir, 'backup-db-r2.sh')], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /R2 backup upload\\/download verification passed/);
    assert.match(result.stdout, /Archive catalog check: PASS/);
    assert.doesNotMatch(result.stdout + result.stderr, /test-access-key|test-secret-key|test-password/);
    const localFiles = (await readdir(backupDir)).filter(name => name.endsWith('.dump'));
    assert.equal(localFiles.length, 1);
    const local = await readFile(join(backupDir, localFiles[0]));
    const remote = await readFile(remoteFile);
    assert.deepEqual(remote, local);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
