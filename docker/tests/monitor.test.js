'use strict';
// BORG_MONITOR_IPS: the guard admits those addresses on the console only, and the gateway
// (wg/monitor-rules.sh) opens only the cell's console port for them. No network, no containers.
//   node --test docker/tests/monitor.test.js        (Node 18 or newer; the gateway part needs a POSIX sh,
//                                                    set BORG_TEST_SH to its path when it is not on PATH)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const G = require('../bin/guard.js');

const REC = 13397, CON = 13398, PEER = 13396;
const MON = '203.0.113.77';

function make(monitors, extra) {
  const logs = [];
  const g = G.createGuard({
    cell: 'cronoTreeCell', monitors: monitors, extra: extra,
    read: function () { return null; }, own: function () { return ['10.0.0.9']; }, live: function () { return []; },
    now: function () { return 1000; }, log: function (l) { logs.push(l); }
  });
  g.refresh();
  return { g: g, logs: logs };
}

test('guard: a monitor address reaches the console, never the receptor or an unguarded port', function () {
  const m = make(MON).g;
  assert.equal(m.check(MON, CON), true);
  assert.equal(m.check(MON, REC), false);
  assert.equal(m.check(MON, PEER), true);            // the peer port is never guarded
  assert.equal(m.check('198.51.100.7', CON), false); // others unchanged
});

test('guard: mapped form, spaces and commas, IPv6 monitor', function () {
  const m = make('::ffff:' + MON + ', 2001:db8::5  198.51.100.9').g;
  assert.equal(m.check(MON, CON), true);
  assert.equal(m.check('::ffff:' + MON, CON), true);
  assert.equal(m.check('2001:DB8::5', CON), true);
  assert.equal(m.check('198.51.100.9', CON), true);
  assert.equal(m.check('198.51.100.9', REC), false);
});

test('guard: junk entries are reported and ignored, valid ones still work', function () {
  const r = make(MON + ' 1.2.3.4/24 nonsense 1.2.3.4;reboot');
  assert.equal(r.g.check(MON, CON), true);
  assert.equal(r.g.check('1.2.3.4', CON), false);
  const line = r.logs.filter(function (l) { return l.indexOf('BORG_MONITOR_IPS') >= 0; });
  assert.equal(line.length, 1);
  assert.match(line[0], /ignoring 3 entry/);
  assert.match(r.logs.join('\n'), /monitor=1 /);
});

test('guard: empty or unset changes nothing; BORG_ALLOW_EXTRA still opens both ports', function () {
  for (const v of [undefined, '', '  , ']) {
    const r = make(v);
    assert.equal(r.g.check(MON, CON), false);
    assert.match(r.logs.join('\n'), /monitor=0 /);
    assert.ok(!r.logs.some(function (l) { return l.indexOf('BORG_MONITOR_IPS') >= 0; }), 'nothing to report');
  }
  const e = make(undefined, MON).g;
  assert.equal(e.check(MON, CON), true);
  assert.equal(e.check(MON, REC), true);
});

// ---- gateway rule generation (wg/monitor-rules.sh) driven with a fake iptables on PATH ----
const RULES = path.join(__dirname, '..', 'wg', 'monitor-rules.sh');
function findSh() {
  const cands = [process.env.BORG_TEST_SH, 'sh'].filter(Boolean);
  for (const c of cands) {
    const r = cp.spawnSync(c, ['-c', 'echo ok'], { encoding: 'utf8' });
    if (!r.error && r.status === 0 && r.stdout.trim() === 'ok') return c;
  }
  return null;
}
const SH = findSh();

// Returns { cmds: [argument lines the shim saw], out: script output }.
function runRules(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monrules-'));
  try {
    const log = path.join(dir, 'calls.txt');
    fs.writeFileSync(path.join(dir, 'iptables'), '#!/bin/sh\necho "$*" >> "' + log.replace(/\\/g, '/') + '"\n', { mode: 0o755 });
    const sep = process.platform === 'win32' ? ';' : ':';
    const r = cp.spawnSync(SH, ['-c', '. "' + RULES.replace(/\\/g, '/') + '"; monitor_rules'], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { PATH: dir + sep + path.dirname(SH) + sep + process.env.PATH }, env)
    });
    assert.equal(r.status, 0, r.stderr);
    const cmds = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : [];
    return { cmds: cmds, out: r.stdout };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const rule = function (ip, port) { return '-A INPUT -i wg0 -s ' + ip + ' -p tcp --dport ' + port + ' -m conntrack --ctstate NEW -j ACCEPT'; };
const gw = SH ? test : test.skip;

gw('gateway: one rule per valid address, console port only, NEW tcp from wg0', function () {
  const r = runRules({ BORG_CELL: 'shardTreeCell', BORG_MONITOR_IPS: MON + ', 198.51.100.9\n10.0.0.1' });
  assert.deepEqual(r.cmds, [rule(MON, 13340), rule('198.51.100.9', 13340), rule('10.0.0.1', 13340)]);
  assert.match(r.out, /monitor 203\.0\.113\.77 may open console port 13340/);
});

gw('gateway: the console port follows BORG_CELL and matches guard.js', function () {
  for (const cell of Object.keys(G.CELL_PORTS)) {
    const r = runRules({ BORG_CELL: cell, BORG_MONITOR_IPS: MON });
    assert.deepEqual(r.cmds, [rule(MON, G.CELL_PORTS[cell].console)], cell);
  }
  const r = runRules({ BORG_CELL: 'noSuchCell', BORG_MONITOR_IPS: MON });
  assert.deepEqual(r.cmds, []);
  assert.match(r.out, /unknown BORG_CELL/);
});

gw('gateway: mapped form is reduced to IPv4; invalid entries produce no command', function () {
  const bad = ['1.2.3.4;reboot', '1.2.3.4/0', '1.2.3.4/32', '0.0.0.0/0', '256.1.1.1', '01.2.3.4', '1.2.3', '1.2.3.4.5',
    '1.2.3.4$(id)', '`id`', '*', '-j', '2001:db8::1', 'example.com', '1..2.3', '.1.2.3', '1.2.3.'];
  for (const b of bad) {
    const r = runRules({ BORG_CELL: 'shardTreeCell', BORG_MONITOR_IPS: b });
    assert.deepEqual(r.cmds, [], b);
    assert.match(r.out, /ignoring/, b);
  }
  const r = runRules({ BORG_CELL: 'shardTreeCell', BORG_MONITOR_IPS: '::ffff:' + MON + ' 1.2.3.4/0 ' + '1.2.3.4;reboot' });
  assert.deepEqual(r.cmds, [rule(MON, 13340)]);
});

gw('gateway: empty or unset adds no rule and prints nothing', function () {
  for (const v of ['', '   ', ' , ']) {
    const r = runRules({ BORG_CELL: 'shardTreeCell', BORG_MONITOR_IPS: v });
    assert.deepEqual(r.cmds, [], JSON.stringify(v));
  }
  const r = runRules({ BORG_CELL: 'shardTreeCell', BORG_MONITOR_IPS: '' });
  assert.equal(r.out, '');
});
