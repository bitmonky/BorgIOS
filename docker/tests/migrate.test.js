'use strict';
// Unit tests for migrate/migrate.sh (the schema migration step), with a fake `mariadb` client
// that keeps the ledger in a text file. Runs the real script under sh, so the ledger logic, the
// log lines and the exit codes are the real ones. Skipped when no POSIX sh is found.
//   node --test docker/tests/        (Node 18 or newer)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'migrate', 'migrate.sh');
const SECRET = 'S3cretPassw0rdValue';

function findSh() {
  const cands = process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\usr\\bin\\sh.exe',
       'C:\\Program Files\\Microsoft Visual Studio\\18\\Community\\Common7\\IDE\\CommonExtensions\\Microsoft\\TeamFoundation\\Team Explorer\\Git\\usr\\bin\\sh.exe']
    : ['/bin/sh'];
  return cands.find(function (p) { return fs.existsSync(p); });
}
const SH = findSh();

// Fake mariadb client: ledger in $FAKE_STATE/ledger.txt ("name sha" lines), SQL read from stdin in
// applied.txt, argv in calls.txt. A statement containing FAIL_ME fails, like a database error.
const FAKE_JS = [
  "const fs = require('fs'), path = require('path');",
  "const st = process.env.FAKE_STATE, args = process.argv.slice(2);",
  "const add = (f, s) => fs.appendFileSync(path.join(st, f), s + '\\n');",
  "const rd = f => { try { return fs.readFileSync(path.join(st, f), 'utf8'); } catch (e) { return ''; } };",
  "add('calls.txt', args.join(' '));",
  "const cnf = args[0].replace('--defaults-extra-file=', '');",
  "if (fs.readFileSync(cnf, 'utf8').includes(process.env.FAKE_SECRET)) add('cnf.txt', 'cnf-has-secret');",
  "const i = args.indexOf('-e'), sql = i < 0 ? '' : args[i + 1];",
  "if (i < 0) { const s = fs.readFileSync(0, 'utf8'); add('applied.txt', s);",
  "  if (s.includes('FAIL_ME')) { console.error('ERROR 1064: fake syntax error'); process.exit(1); } process.exit(0); }",
  "let m;",
  "if (sql === 'SELECT 1') console.log(1);",
  "else if ((m = /^SELECT sha256 .* WHERE name='([^']*)'/.exec(sql))) { const l = rd('ledger.txt').split('\\n').find(x => x.startsWith(m[1] + ' ')); if (l) console.log(l.split(' ')[1]); }",
  "else if ((m = /^REPLACE INTO .* VALUES \\('([^']*)', '([0-9a-f]*)'\\)/.exec(sql))) { if (process.env.FAKE_NO_RECORD) process.exit(1);",
  "  const keep = rd('ledger.txt').split('\\n').filter(x => x && !x.startsWith(m[1] + ' ')); keep.push(m[1] + ' ' + m[2]);",
  "  fs.writeFileSync(path.join(st, 'ledger.txt'), keep.join('\\n') + '\\n'); }",
  ""
].join('\n');
const FAKE = '#!/bin/sh\nexec node "$(dirname "$0")/mariadb.js" "$@"\n';
function setup(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migtest-'));
  const bin = path.join(root, 'bin'), mig = path.join(root, 'mig'), state = path.join(root, 'state');
  [bin, mig, state].forEach(function (d) { fs.mkdirSync(d); });
  fs.writeFileSync(path.join(bin, 'mariadb'), FAKE, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'mariadb.js'), FAKE_JS);
  // sha256sum may be missing from a Windows sh; this stand-in prints the same "<hex>  -" line.
  fs.writeFileSync(path.join(bin, 'sha256sum'), '#!/bin/sh\nexec node -e "process.stdout.write(require(\'crypto\').createHash(\'sha256\').update(require(\'fs\').readFileSync(0)).digest(\'hex\')+\'  -\\\\n\')"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(state, 'ledger.txt'), '');
  fs.writeFileSync(path.join(root, 'pw'), SECRET + '\n');
  Object.keys(files).forEach(function (n) { fs.writeFileSync(path.join(mig, n), files[n]); });
  return { root: root, bin: bin, mig: mig, state: state };
}
function run(t, extraEnv) {
  const shDir = path.dirname(SH);
  const env = Object.assign({}, process.env, {
    PATH: [t.bin, shDir, path.join(shDir, '..', '..', 'usr', 'bin'), process.env.PATH].join(path.delimiter),
    TMPDIR: t.root, FAKE_STATE: t.state, FAKE_SECRET: SECRET,
    MIGRATE_HOST: 'db.test', MIGRATE_USER: 'app', MIGRATE_PASS_FILE: path.join(t.root, 'pw'),
    MIGRATE_DB: 'shellFarmer', MIGRATE_DIR: t.mig
  }, extraEnv || {});
  const r = spawnSync(SH, [SCRIPT], { encoding: 'utf8', env: env });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
const read = function (t, f) { try { return fs.readFileSync(path.join(t.state, f), 'utf8'); } catch (e) { return ''; } };
const opts = { skip: SH ? false : 'no POSIX sh found' };

test('new file is applied and recorded, an unchanged file is then skipped', opts, function () {
  const t = setup({ 'a.sql': 'SELECT 1;\n' });
  let r = run(t);
  assert.equal(r.code, 0);
  assert.match(r.out, /a\.sql: applying \(new\)/);
  assert.match(r.out, /a\.sql: applied/);
  assert.match(read(t, 'ledger.txt'), /^a\.sql [0-9a-f]{64}$/m);
  const applied = read(t, 'applied.txt');
  r = run(t);
  assert.equal(r.code, 0);
  assert.match(r.out, /a\.sql: up to date/);
  assert.doesNotMatch(r.out, /applying/);
  assert.equal(read(t, 'applied.txt'), applied, 'nothing was applied the second time');
});

test('a changed file is applied again and the ledger hash follows', opts, function () {
  const t = setup({ 'a.sql': 'SELECT 1;\n' });
  run(t);
  const before = read(t, 'ledger.txt');
  fs.writeFileSync(path.join(t.mig, 'a.sql'), 'SELECT 2;\n');
  const r = run(t);
  assert.equal(r.code, 0);
  assert.match(r.out, /a\.sql: applying \(changed\)/);
  assert.notEqual(read(t, 'ledger.txt'), before);
  assert.equal(read(t, 'ledger.txt').trim().split('\n').length, 1);
});

test('files are applied in name order, only the new one when another is recorded', opts, function () {
  const t = setup({ '10-a.sql': 'AAA;\n', '20-b.sql': 'BBB;\n' });
  run(t);
  assert.ok(read(t, 'applied.txt').indexOf('AAA') < read(t, 'applied.txt').indexOf('BBB'));
  fs.writeFileSync(path.join(t.mig, '30-c.sql'), 'CCC;\n');
  const r = run(t);
  assert.match(r.out, /10-a\.sql: up to date/);
  assert.match(r.out, /30-c\.sql: applying \(new\)/);
});

test('a failing file stops the run with one clear line, exit 1, and is not recorded', opts, function () {
  const t = setup({ '10-bad.sql': 'FAIL_ME;\n', '20-never.sql': 'NEVER;\n' });
  const r = run(t);
  assert.equal(r.code, 1);
  assert.match(r.err, /\[borgios-migrate\] FAILED: 10-bad\.sql did not apply/);
  assert.equal(read(t, 'ledger.txt'), '');
  assert.doesNotMatch(read(t, 'applied.txt'), /NEVER/);
});

test('an applied file that cannot be recorded fails the run', opts, function () {
  const t = setup({ 'a.sql': 'SELECT 1;\n' });
  const r = run(t, { FAKE_NO_RECORD: '1' });
  assert.equal(r.code, 1);
  assert.match(r.err, /could not be recorded in the ledger/);
});

test('the password reaches the client only through the option file, never argv or output', opts, function () {
  const t = setup({ 'a.sql': 'SELECT 1;\n' });
  const r = run(t);
  assert.match(read(t, 'cnf.txt'), /cnf-has-secret/);
  assert.ok(!read(t, 'calls.txt').includes(SECRET));
  assert.ok(!r.out.includes(SECRET) && !r.err.includes(SECRET));
  assert.deepEqual(fs.readdirSync(t.root).filter(function (n) { return n.startsWith('migrate.'); }), [], 'option file removed');
});

test('missing settings or an unreadable password file fail before touching the database', opts, function () {
  const t = setup({ 'a.sql': 'SELECT 1;\n' });
  const r = run(t, { MIGRATE_PASS_FILE: path.join(t.root, 'nope') });
  assert.equal(r.code, 1);
  assert.match(r.err, /FAILED: MIGRATE_HOST, MIGRATE_USER and a readable MIGRATE_PASS_FILE are required/);
  assert.equal(read(t, 'calls.txt'), '');
});

test('a file name outside [A-Za-z0-9._-] is refused', opts, function () {
  const t = setup({ "it's.sql": 'SELECT 1;\n' });
  const r = run(t);
  assert.equal(r.code, 1);
  assert.match(r.err, /unsupported migration file name/);
});
