'use strict';
// Gateway rules for one or several cells (wg/monitor-rules.sh: peer_rules, monitor_rules), driven with a
// fake iptables on PATH. No network, no containers.
//   node --test docker/tests/gateway-cells.test.js     (Node 18 or newer; needs a POSIX sh,
//                                                        set BORG_TEST_SH to its path when it is not on PATH)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const G = require('../bin/guard.js');

const RULES = path.join(__dirname, '..', 'wg', 'monitor-rules.sh');
const MON = '203.0.113.77';
function findSh() {
  for (const c of [process.env.BORG_TEST_SH, 'sh'].filter(Boolean)) {
    const r = cp.spawnSync(c, ['-c', 'echo ok'], { encoding: 'utf8' });
    if (!r.error && r.status === 0 && r.stdout.trim() === 'ok') return c;
  }
  return null;
}
const SH = findSh();
const gw = SH ? test : test.skip;

// Runs `set -eu; . monitor-rules.sh; <fn> || echo rc=$?` like run-gw.sh does. Returns { cmds, out }.
function run(fn, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gwcells-'));
  try {
    const log = path.join(dir, 'calls.txt');
    fs.writeFileSync(path.join(dir, 'iptables'), '#!/bin/sh\necho "$*" >> "' + log.replace(/\\/g, '/') + '"\n', { mode: 0o755 });
    const sep = process.platform === 'win32' ? ';' : ':';
    const clean = Object.assign({}, process.env);
    ['BORG_CELL', 'BORG_CELLS', 'BORG_PORT', 'BORG_MONITOR_IPS'].forEach(function (k) { delete clean[k]; });
    const r = cp.spawnSync(SH, ['-c', 'set -eu; . "' + RULES.replace(/\\/g, '/') + '"; ' + fn + ' || echo "rc=$?"'], {
      encoding: 'utf8', env: Object.assign(clean, { PATH: dir + sep + path.dirname(SH) + sep + process.env.PATH }, env)
    });
    assert.equal(r.status, 0, r.stderr);
    const cmds = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : [];
    return { cmds: cmds, out: r.stdout };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const peer = function (p) { return '-A INPUT -i wg0 -p tcp --dport ' + p + ' -m conntrack --ctstate NEW -j ACCEPT'; };
const con = function (ip, p) { return '-A INPUT -i wg0 -s ' + ip + ' -p tcp --dport ' + p + ' -m conntrack --ctstate NEW -j ACCEPT'; };

gw('single cell, nothing set: the old default, one rule for 13350', function () {
  const r = run('peer_rules', {});
  assert.deepEqual(r.cmds, [peer(13350)]);
  assert.doesNotMatch(r.out, /rc=/);
});

gw('single cell: BORG_PORT is used as before, BORG_CELL changes only the console port', function () {
  const r = run('peer_rules; monitor_rules', { BORG_CELL: 'cronoTreeCell', BORG_PORT: '13396', BORG_MONITOR_IPS: MON });
  assert.deepEqual(r.cmds, [peer(13396), con(MON, 13398)]);
});

gw('BORG_CELLS: one peer rule per cell, ports from the table, BORG_PORT ignored', function () {
  const r = run('peer_rules', { BORG_CELLS: 'shardTreeCell,cronoTreeCell', BORG_PORT: '9999' });
  assert.deepEqual(r.cmds, [peer(13350), peer(13396)]);
  assert.match(r.out, /peer port 13350 open for shardTreeCell/);
  assert.match(r.out, /peer port 13396 open for cronoTreeCell/);
});

gw('BORG_CELLS: spaces, commas, newlines and duplicates', function () {
  const r = run('peer_rules', { BORG_CELLS: ' shardTreeCell ,, cronoTreeCell\nshardTreeCell ' });
  assert.deepEqual(r.cmds, [peer(13350), peer(13396)]);
});

gw('BORG_CELLS with an only-blank value behaves as unset (single cell)', function () {
  for (const v of ['', '  ', ' , ']) {
    const r = run('peer_rules', { BORG_CELLS: v });
    assert.deepEqual(r.cmds, [peer(13350)], JSON.stringify(v));
  }
});

gw('BORG_CELLS: the console rules cover each cell for each monitor address', function () {
  const r = run('monitor_rules', { BORG_CELLS: 'shardTreeCell,cronoTreeCell', BORG_MONITOR_IPS: MON + ' 198.51.100.9' });
  assert.deepEqual(r.cmds, [con(MON, 13340), con('198.51.100.9', 13340), con(MON, 13398), con('198.51.100.9', 13398)]);
  assert.equal((r.out.match(/ignoring/g) || []).length, 0);
});

gw('BORG_CELLS: a junk monitor address is reported once, not once per cell', function () {
  const r = run('monitor_rules', { BORG_CELLS: 'shardTreeCell,cronoTreeCell', BORG_MONITOR_IPS: MON + ' 1.2.3.4;reboot' });
  assert.deepEqual(r.cmds, [con(MON, 13340), con(MON, 13398)]);
  assert.equal((r.out.match(/ignoring/g) || []).length, 1);
});

gw('BORG_CELLS: no monitor addresses, no console rule', function () {
  const r = run('monitor_rules', { BORG_CELLS: 'shardTreeCell,cronoTreeCell' });
  assert.deepEqual(r.cmds, []);
  assert.equal(r.out, '');
});

gw('every cell of the table: peer and console ports match guard.js', function () {
  for (const cell of Object.keys(G.CELL_PORTS)) {
    const r = run('peer_rules; monitor_rules', { BORG_CELLS: cell, BORG_MONITOR_IPS: MON });
    assert.deepEqual(r.cmds, [peer(G.CELL_PORTS[cell].peer), con(MON, G.CELL_PORTS[cell].console)], cell);
  }
});

gw('BORG_CELLS: an unknown or hostile name fails peer_rules and adds NO rule, not even for the valid ones', function () {
  const bad = ['noSuchCell', '13396', '13396; reboot', 'cronoTreeCell;reboot', 'cronoTreeCell$(id)', '`id`', '*', '-j', 'cronoTreeCell/../x',
    '13396-13400', '0.0.0.0/0', 'CRONOTREECELL', 'shardTreeCel'];
  for (const b of bad) {
    const r = run('peer_rules', { BORG_CELLS: 'shardTreeCell,' + b });
    assert.deepEqual(r.cmds, [], b);
    assert.match(r.out, /FATAL: BORG_CELLS: unknown cell/, b);
    assert.match(r.out, /rc=1/, b);
  }
});

gw('BORG_CELLS: a hostile name is also harmless in monitor_rules (no command for it)', function () {
  const r = run('monitor_rules', { BORG_CELLS: 'cronoTreeCell,13396; reboot', BORG_MONITOR_IPS: MON });
  assert.deepEqual(r.cmds, [con(MON, 13398)]);
  assert.match(r.out, /unknown BORG_CELL name/);
});

gw('single cell: BORG_PORT must be a plain port number', function () {
  const bad = ['13396; reboot', '13396 13350', '0', '65536', '123456', '-1', '1e3', '0x10', '13396-13400', '$(id)', '*'];
  for (const b of bad) {
    const r = run('peer_rules', { BORG_PORT: b });
    assert.deepEqual(r.cmds, [], b);
    assert.match(r.out, /FATAL: BORG_PORT/, b);
    assert.match(r.out, /rc=1/, b);
  }
  assert.deepEqual(run('peer_rules', { BORG_PORT: '1' }).cmds, [peer(1)]);
  assert.deepEqual(run('peer_rules', { BORG_PORT: '65535' }).cmds, [peer(65535)]);
});

gw('single cell: an empty BORG_PORT is the default 13350, as before', function () {
  assert.deepEqual(run('peer_rules', { BORG_PORT: '' }).cmds, [peer(13350)]);
});