/******************************************************************
borgTestEnvMgr.js  —  Container Test Network Manager
Provides the Core Systems Engineer specialty the ability to
spin up isolated multi-node PeerTree test networks in Docker.
******************************************************************/
'use strict';

const fs      = require('fs');
const path    = require('path');
const crypto  = require('crypto');
const { execFile } = require('child_process');

const TEST_ROOT        = '/peerTree/testenv/';
const REGISTRY_FILE    = path.join(TEST_ROOT, 'registry.json');
const SYSTEMS_FILE     = path.join(TEST_ROOT, 'systems.json');
const AUDIT_FILE       = path.join(TEST_ROOT, 'audit.log');
const DEFAULT_NODE_MIN = 3;
const DEFAULT_NODE_MAX = 5;
const DEFAULT_NODES    = 3;
const START_TIMEOUT_MS = 90 * 1000;
const DOCKER_TIMEOUT   = 120 * 1000;
const MAX_LOG_TAIL     = 500;
const PROBE_TIMEOUT_MS = 30 * 1000;

class BorgTestEnvMgr {
  constructor(net, brain) {
    this.net   = net;
    this.brain = brain;
    this.envs  = {};
    this.nextId = 1;

    this._ensureRoot();
    this._loadRegistry();
    this._loadSystems();
    this._reapOrphans();
  }

  /* ============================================================
     Bootstrapping / registry
     ============================================================ */

  _ensureRoot() {
    try { fs.mkdirSync(TEST_ROOT, { recursive: true }); } catch (_) {}
  }

  _loadRegistry() {
    try {
      const j = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
      this.envs   = j.envs || {};
      this.nextId = j.nextId || 1;
    } catch (_) {
      this.envs = {};
      this.nextId = 1;
    }
  }

  _saveRegistry() {
    const j = { nextId: this.nextId, envs: this.envs };
    const tmp = REGISTRY_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(j, null, 2));
    fs.renameSync(tmp, REGISTRY_FILE);
  }

  _loadSystems() {
    const defaults = {
      borgAgentCell: {
        entry: 'borgAgentCell.js',
        netPort: 13550,
        recpPort: 1396,
        monPort: 13551,
        maxChildren: 25,
        netName: 'borgAgentCell',
        entryArgs: [],
        requiredFiles: [
          { filename: 'borgAgentCell.js' },
          { filename: 'borgAgentObj.js' },
          { filename: 'borgAgentBrain.js' },
          { filename: 'borgCoreSystems.js' },
          { filename: 'borgAccessAPI.js' },
          { filename: 'borgIOSptreeAPI.js' },
          { filename: 'borgIOSmemoryMgr.js' },
          { filename: 'borgRepoStreamMgr.js' },
          { filename: 'networkWebConsole.js' },
          { filename: 'BorgECMail.js' },
          { filename: 'peerCrypt.js' },
          { filename: 'mkyDatef.js' },
          { filename: 'addslashes.js' },
          { filename: 'peerTree.js' }
        ]
      }
    };
    let user = {};
    try { user = JSON.parse(fs.readFileSync(SYSTEMS_FILE, 'utf8')); } catch (_) {}
    this.systems = Object.assign({}, defaults, user);
  }

  _resolveSystem(name) {
    this._loadSystems();
    return this.systems[name] || null;
  }

  _allocateEnvId() {
    return this.nextId++;
  }

  _subnetForId(id) {
    const octet = (id % 250) + 1;
    return `10.224.${octet}.0/24`;
  }

  _audit(action, detail) {
    const rec = { ts: Date.now(), action, detail };
    try { fs.appendFileSync(AUDIT_FILE, JSON.stringify(rec) + '\n'); } catch (_) {}
    try {
      const memoryID = crypto.createHash('sha256').update(JSON.stringify(rec)).digest('hex');
      this.brain.RASB.push({ mhash: memoryID, memStr: `[TestEnv] ${action}: ${JSON.stringify(detail)}` });
    } catch (_) {}
  }

  /* ============================================================
     Orphan reaping on startup
     ============================================================ */

  async _reapOrphans() {
    setImmediate(async () => {
      try {
        const running = await this._dockerPs();
        for (const envName of Object.keys(this.envs)) {
          const env = this.envs[envName];
          const alive = (env.containers || []).filter(c => running.includes(c));
          if (env.status === 'running' && alive.length === 0) {
            env.status = 'stopped';
            this._audit('reap:missing', { envName });
          } else if (env.status !== 'running' && alive.length > 0) {
            env.status = 'running';
            env.containers = alive;
            this._audit('reap:reattach', { envName, alive });
          }
        }
        this._saveRegistry();
      } catch (err) {
        this._audit('reap:error', { error: err.message });
      }
    });
  }

  reapOnShutdown() {
    const names = Object.keys(this.envs).filter(n => this.envs[n].status === 'running');
    for (const n of names) {
      try {
        execFile('docker', ['compose', '-p', `borgtest-${n}`, 'stop'], { timeout: 30000 }, () => {});
      } catch (_) {}
    }
  }

  /* ============================================================
     Protocol entry
     ============================================================ */

  async handleBorgResponse(r) {
    switch (r.req) {
      case 'createTestEnv':   return this.handleCreate(r);
      case 'listTestFiles':   return this.handleListFiles(r);
      case 'writeTestFile':   return this.handleWrite(r);
      case 'deleteTestFile':  return this.handleDelete(r);
      case 'buildTestEnv':    return this.handleBuild(r);
      case 'startTestEnv':    return this.handleStart(r);
      case 'stopTestEnv':     return this.handleStop(r);
      case 'readTestLog':     return this.handleReadLog(r);
      case 'execInNode':      return this.handleExec(r);
      case 'runNetworkProbe': return this.handleProbe(r);
      case 'listTestEnvs':    return this.handleList(r);
      case 'envStatus':       return this.handleStatus(r);
      case 'tearDownTestEnv': return this.handleTearDown(r);
      default:                return false;
    }
  }

  /* ============================================================
     createTestEnv
     ============================================================ */

  async handleCreate(r) {
    try {
      if (!r.envName || !/^[a-zA-Z0-9_-]{1,32}$/.test(r.envName)) {
        this.brain.respondEr('envName required and must match [a-zA-Z0-9_-]{1,32}', r);
        return true;
      }
      if (!r.system) {
        this.brain.respondEr('system required (e.g. "borgAgentCell")', r);
        return true;
      }
      if (this.envs[r.envName]) {
        this.brain.respondEr(`envName '${r.envName}' already exists`, r);
        return true;
      }
      let nodeCount = parseInt(r.nodeCount, 10) || DEFAULT_NODES;
      if (nodeCount < DEFAULT_NODE_MIN) nodeCount = DEFAULT_NODE_MIN;
      if (nodeCount > DEFAULT_NODE_MAX) nodeCount = DEFAULT_NODE_MAX;

      const desc = this._resolveSystem(r.system);
      if (!desc) {
        this.brain.respondEr(`Unknown system '${r.system}'. Add it to systems.json first.`, r);
        return true;
      }

      const envId   = this._allocateEnvId();
      const envName = r.envName;
      const envDir  = path.join(TEST_ROOT, envName);
      const srcDir  = path.join(envDir, 'src');
      const keysDir = path.join(envDir, 'keys');
      const logDir  = path.join(envDir, 'logs');
      const dlDir   = path.join(envDir, 'downloads');

      for (const d of [envDir, srcDir, keysDir, logDir, dlDir]) {
        fs.mkdirSync(d, { recursive: true });
      }

      // Copy certs from parent
      const parentKey  = path.join(process.cwd(), 'keys', 'privkey.pem');
      const parentCert = path.join(process.cwd(), 'keys', 'fullchain.pem');
      let certsCopied = false;
      try {
        fs.copyFileSync(parentKey,  path.join(keysDir, 'privkey.pem'));
        fs.copyFileSync(parentCert, path.join(keysDir, 'fullchain.pem'));
        certsCopied = true;
      } catch (err) {
        this._audit('create:certs-missing', { envName, err: err.message });
      }

      // Pull required files from the PeerTree file store
      const pulled = [];
      const failed = [];
      for (const f of desc.requiredFiles) {
        const fname    = f.filename;
        const fpath    = f.path     || '/';
        const folderID = f.folderID !== undefined ? f.folderID : 0;
        const rname    = f.rname    || 'BorgIOS';
        try {
          const content = await this.brain.getRepoFileByName(rname, fname, fpath, folderID);
          if (content === null || content === undefined) {
            failed.push({ fname, reason: 'not-found' });
            continue;
          }
          const relOut = path.join(srcDir, fname);
          fs.writeFileSync(relOut, content);
          pulled.push(fname);
        } catch (err) {
          failed.push({ fname, reason: err.message });
        }
      }

      if (pulled.length === 0) {
        this.brain.respondEr(`No source files could be pulled for system '${r.system}'. Check repo access.`, r);
        return true;
      }

      // Generate harness files
      this._genEntryShim(envDir, desc);
      this._genDockerfile(envDir);
      this._genCompose(envDir, envName, envId, desc, nodeCount);
      this._genProbes(envDir);

      this.envs[envName] = {
        envName, id: envId, system: r.system, subnet: this._subnetForId(envId),
        nodeCount, status: 'created', certsCopied,
        createdAt: Date.now(), lastActionAt: Date.now(),
        containers: [],
        pulledFiles: pulled, failedFiles: failed
      };
      this._saveRegistry();
      this._audit('create:ok', { envName, envId, system: r.system, nodeCount, pulled: pulled.length, failed });

      this.brain.respondToBorg(r,
        `OK test env '${envName}' created (id=${envId}, subnet=${this._subnetForId(envId)}, nodes=${nodeCount}). ` +
        `Pulled ${pulled.length} files${failed.length ? `, ${failed.length} failed` : ''}. ` +
        `Next: writeTestFile (optional) -> buildTestEnv -> startTestEnv.`
      );
      return true;
    } catch (err) {
      this.brain.respondEr(`createTestEnv error: ${err.message}`, r);
      return true;
    }
  }

  /* ============================================================
     File operations inside sandbox
     ============================================================ */

  _assertInside(root, target) {
    const resolved = path.resolve(root, target);
    const rootResolved = path.resolve(root);
    if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
      throw new Error(`Path escape blocked: ${target}`);
    }
    return resolved;
  }

  async handleListFiles(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      const srcDir = path.join(TEST_ROOT, env.envName, 'src');
      const files = fs.readdirSync(srcDir);
      this.brain.respondToBorg(r, `OK files in ${env.envName}/src: ${JSON.stringify(files)}`);
      return true;
    } catch (err) {
      this.brain.respondEr(`listTestFiles error: ${err.message}`, r);
      return true;
    }
  }

  async handleWrite(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      if (!r.relPath || typeof r.relPath !== 'string') {
        this.brain.respondEr('relPath required', r); return true;
      }

      // Accept either content (string) or lines (array of strings).
      // lines is safer for LLM-generated JSON because each element is a
      // short string that rarely needs escaping; content is kept for
      // backward compatibility and small edits.
      let content = null;
      if (Array.isArray(r.lines) && r.lines.every(x => typeof x === 'string')) {
        content = r.lines.join('\n');
      } else if (typeof r.content === 'string') {
        content = r.content;
      } else {
        this.brain.respondEr('content (string) or lines (array of strings) required', r);
        return true;
      }

      const srcDir = path.join(TEST_ROOT, env.envName, 'src');
      const safeRel = r.relPath.replace(/^src\//, '').replace(/^\/+/, '');
      const target = this._assertInside(srcDir, safeRel);
      fs.writeFileSync(target, content);
      env.status = 'modified';
      env.lastActionAt = Date.now();
      this._saveRegistry();
      this._audit('write', { envName: env.envName, relPath: safeRel, bytes: content.length });
      this.brain.respondToBorg(r, `OK wrote ${safeRel} (${content.length} bytes) in env '${env.envName}'.`);
      return true;
    } catch (err) {
      this.brain.respondEr(`writeTestFile error: ${err.message}`, r);
      return true;
    }
  }

  async handleDelete(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      if (!r.relPath) { this.brain.respondEr('relPath required', r); return true; }
      const srcDir = path.join(TEST_ROOT, env.envName, 'src');
      const safeRel = r.relPath.replace(/^src\//, '').replace(/^\/+/, '');
      const target = this._assertInside(srcDir, safeRel);
      if (fs.existsSync(target)) fs.unlinkSync(target);
      env.status = 'modified';
      this._saveRegistry();
      this._audit('delete', { envName: env.envName, relPath: safeRel });
      this.brain.respondToBorg(r, `OK deleted ${safeRel}.`);
      return true;
    } catch (err) {
      this.brain.respondEr(`deleteTestFile error: ${err.message}`, r);
      return true;
    }
  }

  /* ============================================================
     Build / start / stop
     ============================================================ */

  async handleBuild(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      const envDir = path.join(TEST_ROOT, env.envName);
      const image  = this._imageName(env.envName);
      const out = await this._docker(['build', '-t', image, envDir], envDir, DOCKER_TIMEOUT * 3);
      if (!out.ok) {
        this.brain.respondEr(`build failed: ${out.stderr.slice(-800)}`, r);
        return true;
      }
      env.status = 'built';
      env.lastActionAt = Date.now();
      this._saveRegistry();
      this._audit('build:ok', { envName: env.envName, image });
      this.brain.respondToBorg(r, `OK built image ${image}.`);
      return true;
    } catch (err) {
      this.brain.respondEr(`buildTestEnv error: ${err.message}`, r);
      return true;
    }
  }

  async handleStart(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      const envDir = path.join(TEST_ROOT, env.envName);
      const project = `borgtest-${env.envName}`;
      const out = await this._docker(['compose', '-p', project, 'up', '-d'], envDir, DOCKER_TIMEOUT * 2);
      if (!out.ok) {
        this.brain.respondEr(`start failed: ${out.stderr.slice(-800)}`, r);
        return true;
      }
      const ready = await this._awaitReady(project, env.nodeCount, START_TIMEOUT_MS);
      const containers = [];
      for (let i = 0; i < env.nodeCount; i++) containers.push(`borgtest-${env.envName}-node-${i}`);
      env.containers = containers;
      env.status = ready ? 'running' : 'starting';
      env.lastActionAt = Date.now();
      this._saveRegistry();
      this._audit('start', { envName: env.envName, ready });
      if (ready) {
        this.brain.respondToBorg(r, `OK test env '${env.envName}' running (${env.nodeCount} nodes). Use readTestLog / runNetworkProbe.`);
      } else {
        this.brain.respondToBorg(r, `Test env '${env.envName}' started but readiness probe timed out. Check readTestLog.`);
      }
      return true;
    } catch (err) {
      this.brain.respondEr(`startTestEnv error: ${err.message}`, r);
      return true;
    }
  }

  async handleStop(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      const envDir = path.join(TEST_ROOT, env.envName);
      const project = `borgtest-${env.envName}`;
      const out = await this._docker(['compose', '-p', project, 'stop'], envDir, DOCKER_TIMEOUT);
      env.status = 'stopped';
      env.lastActionAt = Date.now();
      this._saveRegistry();
      this._audit('stop', { envName: env.envName, ok: out.ok });
      this.brain.respondToBorg(r, out.ok ? `OK stopped '${env.envName}'.` : `Stop returned non-zero: ${out.stderr.slice(-200)}`);
      return true;
    } catch (err) {
      this.brain.respondEr(`stopTestEnv error: ${err.message}`, r);
      return true;
    }
  }

  async handleTearDown(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      const envDir = path.join(TEST_ROOT, env.envName);
      const project = `borgtest-${env.envName}`;
      await this._docker(['compose', '-p', project, 'down', '-v', '--remove-orphans'], envDir, DOCKER_TIMEOUT * 2);
      await this._docker(['rmi', '-f', this._imageName(env.envName)], process.cwd(), DOCKER_TIMEOUT).catch(() => {});
      try { fs.rmSync(envDir, { recursive: true, force: true }); } catch (_) {}
      delete this.envs[env.envName];
      this._saveRegistry();
      this._audit('teardown', { envName: r.envName });
      this.brain.respondToBorg(r, `OK tore down '${r.envName}' (containers, image, sandbox removed).`);
      return true;
    } catch (err) {
      this.brain.respondEr(`tearDownTestEnv error: ${err.message}`, r);
      return true;
    }
  }

  /* ============================================================
     Logs / exec / probes
     ============================================================ */

  async handleReadLog(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      const node = r.node || 'node-0';
      const tail = Math.min(parseInt(r.tailLines, 10) || 200, MAX_LOG_TAIL);
      const container = `borgtest-${env.envName}-${node}`;
      const out = await this._docker(['logs', '--tail', String(tail), container], process.cwd(), DOCKER_TIMEOUT);
      const text = (out.stdout || '') + (out.stderr || '');
      this._audit('readLog', { envName: env.envName, node, tail, bytes: text.length });
      this.brain.respondToBorg(r, `OK log (${container}):\n${text.slice(-4000)}`);
      return true;
    } catch (err) {
      this.brain.respondEr(`readTestLog error: ${err.message}`, r);
      return true;
    }
  }

  async handleExec(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      const node = r.node || 'node-0';
      const container = `borgtest-${env.envName}-${node}`;
      const argv = this._sanitizeExec(r);
      if (!argv) return true;
      const out = await this._docker(['exec', container, ...argv], process.cwd(), DOCKER_TIMEOUT);
      const text = (out.stdout || '') + (out.stderr || '');
      this._audit('exec', { envName: env.envName, node, argv, code: out.code });
      this.brain.respondToBorg(r, `OK exec ${argv.join(' ')} (code ${out.code}):\n${text.slice(-4000)}`);
      return true;
    } catch (err) {
      this.brain.respondEr(`execInNode error: ${err.message}`, r);
      return true;
    }
  }

  _sanitizeExec(r) {
    const verb = r.verb;
    const args = r.args || {};
    const safePath = (p) => {
      if (typeof p !== 'string') return null;
      if (/[;&|`$><\n\r]/.test(p)) return null;
      if (p.includes('..')) return null;
      if (!p.startsWith('/borg') && !p.startsWith('/tmp') && !p.startsWith('.')) return null;
      return p;
    };
    switch (verb) {
      case 'ls': {
        const p = safePath(args.path || '/borg');
        if (!p) { this.brain.respondEr('ls: invalid path', r); return null; }
        return ['ls', '-la', p];
      }
      case 'cat': {
        const p = safePath(args.path);
        if (!p) { this.brain.respondEr('cat: invalid path', r); return null; }
        return ['cat', p];
      }
      case 'tail': {
        const p = safePath(args.path);
        const n = Math.min(parseInt(args.n, 10) || 100, MAX_LOG_TAIL);
        if (!p) { this.brain.respondEr('tail: invalid path', r); return null; }
        return ['tail', '-n', String(n), p];
      }
      case 'ps':      return ['ps', 'aux'];
      case 'netstat': return ['netstat', '-tlnp'];
      case 'grep': {
        if (typeof args.pattern !== 'string' || /[;&|`$><\n\r]/.test(args.pattern)) {
          this.brain.respondEr('grep: invalid pattern', r); return null;
        }
        const files = (args.files || []).map(safePath).filter(Boolean);
        if (files.length === 0) { this.brain.respondEr('grep: no valid files', r); return null; }
        return ['grep', '-n', args.pattern, ...files];
      }
      case 'node-probe': {
        if (typeof args.probe !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(args.probe)) {
          this.brain.respondEr('node-probe: invalid probe name', r); return null;
        }
        return ['node', `/borg/probes/${args.probe}.js`];
      }
      case 'ping-peer': {
        if (typeof args.host !== 'string' || !/^[a-z0-9-]+$/.test(args.host)) {
          this.brain.respondEr('ping-peer: invalid host', r); return null;
        }
        const port = parseInt(args.port, 10) || 1396;
        return ['curl', '-sk', '--max-time', '5', `https://${args.host}:${port}/`];
      }
      default:
        this.brain.respondEr(`execInNode: unknown verb '${verb}'. Allowed: ls, cat, tail, ps, netstat, grep, node-probe, ping-peer.`, r);
        return null;
    }
  }

  async handleProbe(r) {
    try {
      const env = this._requireEnv(r.envName, r); if (!env) return true;
      const probe = r.probe;
      const allowed = ['peerDiscovery', 'bcastHello', 'chatPing', 'docHistoryShare', 'custom'];
      if (!allowed.includes(probe)) {
        this.brain.respondEr(`unknown probe '${probe}'. Allowed: ${allowed.join(', ')}`, r);
        return true;
      }
      let node = r.node || 'node-1';
      if (probe === 'bcastHello') node = r.node || 'node-0';
      const container = `borgtest-${env.envName}-${node}`;

      let argv;
      if (probe === 'custom') {
        if (typeof r.script !== 'string' || r.script.length > 4000) {
          this.brain.respondEr('custom probe requires script string (<=4000 bytes)', r); return true;
        }
        const b64 = Buffer.from(r.script).toString('base64');
        await this._docker(['exec', container, 'sh', '-c', `echo ${b64} | base64 -d > /tmp/probe.js`], process.cwd(), DOCKER_TIMEOUT);
        argv = ['node', '/tmp/probe.js'];
      } else {
        argv = ['node', `/borg/probes/${probe}.js`];
      }

      const start = Date.now();
      const out = await this._docker(['exec', container, ...argv], process.cwd(), PROBE_TIMEOUT_MS);
      const text = (out.stdout || '') + (out.stderr || '');
      let result = null;
      try { result = JSON.parse(out.stdout.trim().split('\n').pop()); } catch (_) {}
      this._audit('probe', { envName: env.envName, node, probe, code: out.code, ms: Date.now() - start });
      const summary = result ? JSON.stringify(result) : text.slice(-2000);
      this.brain.respondToBorg(r, `OK probe ${probe} on ${node} (code ${out.code}):\n${summary}`);
      return true;
    } catch (err) {
      this.brain.respondEr(`runNetworkProbe error: ${err.message}`, r);
      return true;
    }
  }

  /* ============================================================
     List / status
     ============================================================ */

  async handleList(r) {
    const summary = Object.values(this.envs).map(e => ({
      envName: e.envName, id: e.id, system: e.system, status: e.status,
      nodes: e.nodeCount, subnet: e.subnet
    }));
    this.brain.respondToBorg(r, `OK test envs: ${JSON.stringify(summary)}`);
    return true;
  }

  async handleStatus(r) {
    const env = this._requireEnv(r.envName, r); if (!env) return true;
    this.brain.respondToBorg(r, `OK status: ${JSON.stringify(env)}`);
    return true;
  }

  /* ============================================================
     Harness generators
     ============================================================ */

  _genEntryShim(envDir, desc) {
    const shim = `// container-entry.js — injected by BorgTestEnvMgr, DO NOT EDIT in src/
'use strict';
const path = require('path');

// 1) Populate the overlay BEFORE the entry module loads.
global.__BORG_TEST_ENV__ = {
  nodeIndex:     parseInt(process.env.BORG_NODE_INDEX    || '0',     10),
  bootstrap:     process.env.BORG_BOOTSTRAP === '1',
  bootstrapHost: process.env.BORG_BOOTSTRAP_HOST || null,
  netName:       process.env.BORG_NET_NAME       || 'borgAgentCell',
  netPort:       parseInt(process.env.BORG_NET_PORT     || '13550', 10),
  recpPort:      parseInt(process.env.BORG_RECP_PORT    || '1396',  10),
  monPort:       parseInt(process.env.BORG_MON_PORT     || '13551', 10),
  maxChildren:   parseInt(process.env.BORG_MAX_CHILDREN || '25',    10)
};

// 2) Now load the system under test. borgAgentCell.js reads the
//    overlay synchronously and merges it over its production defaults.
require(path.join(__dirname, ${JSON.stringify(desc.entry)}));
`;
    fs.writeFileSync(path.join(envDir, 'src', 'container-entry.js'), shim);
  }

  _genDockerfile(envDir) {
    const dockerfile = `FROM node:20-alpine
RUN apk add --no-cache openssl bash curl net-tools
WORKDIR /borg
COPY src/ /borg/
COPY keys/ /borg/keys/
COPY probes/ /borg/probes/
RUN if [ -f /borg/package.json ]; then npm install --omit=dev || true; fi
ENV NODE_TLS_REJECT_UNAUTHORIZED=0
ENV NODE_ENV=test
CMD ["node", "container-entry.js"]
`;
    fs.writeFileSync(path.join(envDir, 'Dockerfile'), dockerfile);
  }

  _genCompose(envDir, envName, envId, desc, nodeCount) {
    const subnet = this._subnetForId(envId);
    const image  = this._imageName(envName);
    let yaml = `version: "3.8"
networks:
  borgtest:
    driver: bridge
    ipam:
      config:
        - subnet: ${subnet}
services:
`;
    for (let i = 0; i < nodeCount; i++) {
      const isBootstrap = i === 0;
      yaml += `  node-${i}:
    image: ${image}
    container_name: borgtest-${envName}-node-${i}
    hostname: node-${i}
    environment:
      - BORG_NODE_INDEX=${i}
      - BORG_NET_NAME=${desc.netName}
      - BORG_NET_PORT=${desc.netPort}
      - BORG_RECP_PORT=${desc.recpPort}
      - BORG_MON_PORT=${desc.monPort}
      - BORG_BOOTSTRAP=${isBootstrap ? '1' : '0'}
${isBootstrap ? '' : `      - BORG_BOOTSTRAP_HOST=node-0\n`}    volumes:
      - ./logs/node-${i}:/borg/logs
      - ./downloads/node-${i}:/borg/downloads
    networks: [borgtest]
    mem_limit: 512m
    cpus: 0.5
    pids_limit: 256
    restart: "no"
${isBootstrap ? '' : '    depends_on: [node-0]\n'}
`;
    }
    fs.writeFileSync(path.join(envDir, 'docker-compose.yml'), yaml);
  }

  _genProbes(envDir) {
    const probesDir = path.join(envDir, 'probes');
    fs.mkdirSync(probesDir, { recursive: true });

    fs.writeFileSync(path.join(probesDir, 'peerDiscovery.js'), `
// peerDiscovery.js — P1 placeholder: verifies receptor HTTPS connectivity.
// Real P2P probe reusing /borg/peerTree.js is a P3 task.
'use strict';
const https = require('https');
const cfg = global.__BORG_TEST_ENV__ || {};
const host = cfg.bootstrapHost || 'node-0';
const port = cfg.recpPort || 1396;
const agent = new https.Agent({ rejectUnauthorized: false });
const req = https.request({ host, port, path: '/', method: 'GET', agent }, (res) => {
  let n = 0; res.on('data', () => n++); res.on('end', () => {
    console.log(JSON.stringify({ ok: res.statusCode === 200, status: res.statusCode, bytes: n }));
  });
});
req.on('error', (e) => console.log(JSON.stringify({ ok: false, error: e.message })));
req.end();
`);

    fs.writeFileSync(path.join(probesDir, 'bcastHello.js'), `
'use strict';
console.log(JSON.stringify({ ok: true, note: 'bcastHello placeholder' }));
`);

    fs.writeFileSync(path.join(probesDir, 'chatPing.js'), `
'use strict';
console.log(JSON.stringify({ ok: true, note: 'chatPing placeholder' }));
`);

    fs.writeFileSync(path.join(probesDir, 'docHistoryShare.js'), `
'use strict';
console.log(JSON.stringify({ ok: true, note: 'docHistoryShare placeholder' }));
`);

    fs.writeFileSync(path.join(probesDir, 'custom.js'), `
'use strict';
console.log(JSON.stringify({ ok: true, note: 'custom placeholder' }));
`);
  }

  /* ============================================================
     Docker helpers
     ============================================================ */

  _imageName(envName) {
    return ('borgtest-' + envName).toLowerCase().replace(/[^a-z0-9_.-]/g, '-');
  }

  _docker(args, cwd, timeoutMs) {
    return new Promise((resolve) => {
      execFile('docker', args, { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? (err.code || 1) : 0,
          stdout: stdout || '',
          stderr: stderr || (err ? err.message : '')
        });
      });
    });
  }

  async _dockerPs() {
    const out = await this._docker(['ps', '--format', '{{.Names}}'], process.cwd(), 15000);
    if (!out.ok) return [];
    return out.stdout.split('\n').map(s => s.trim()).filter(Boolean);
  }

  async _awaitReady(project, nodeCount, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      let allReady = true;
      for (let i = 0; i < nodeCount; i++) {
        const c = `${project}-node-${i}`;
        const out = await this._docker(['logs', c], process.cwd(), 10000);
        const text = (out.stdout || '') + (out.stderr || '');
        if (!/receptor running on port/i.test(text)) { allReady = false; break; }
      }
      if (allReady) return true;
      await new Promise(r => setTimeout(r, 2000));
    }
    return false;
  }

  /* ============================================================
     Prompt section
     ============================================================ */

  getTestEnvProtocols() {
    return `
      Test Environment Protocols (Core Systems Engineer only):

      You can spin up isolated multi-node PeerTree test networks in Docker.
      Containers run the source you pull from the PeerTree file store. You can
      edit files, build, run, probe, and tear down. Nothing touches production.

      1. Create a test env (pulls requiredFiles from the repo into sandbox):
         {"req":"createTestEnv","envName":"myTest","system":"borgAgentCell","nodeCount":3,"agentID":"..."}
         required fields: envName, system, agentID. nodeCount defaults to 3, min 3, max 5.

      2. List files in the sandbox src/ directory:
         {"req":"listTestFiles","envName":"myTest","agentID":"..."}

      3. Overwrite a source file in the sandbox. Two forms are accepted:
         (a) content (single string):
             {"req":"writeTestFile","envName":"myTest","relPath":"borgAgentBrain.js","content":"...","agentID":"..."}
         (b) lines (array of strings, PREFERRED for anything longer than a few lines):
             {"req":"writeTestFile","envName":"myTest","relPath":"borgAgentBrain.js","lines":["line1","line2",...],"agentID":"..."}
         Only files under src/ can be written. Path traversal is blocked.

      4. Delete a sandbox file:
         {"req":"deleteTestFile","envName":"myTest","relPath":"old.js","agentID":"..."}

      5. Build the image (installs npm deps inside the container if package.json exists):
         {"req":"buildTestEnv","envName":"myTest","agentID":"..."}

      6. Start the network:
         {"req":"startTestEnv","envName":"myTest","agentID":"..."}
         Waits up to 90s for every node's receptor-ready log line.

      7. Inspect logs from a specific node:
         {"req":"readTestLog","envName":"myTest","node":"node-1","tailLines":200,"agentID":"..."}

      8. Run a whitelisted inspection verb inside a node:
         {"req":"execInNode","envName":"myTest","node":"node-0","verb":"ls","args":{"path":"/borg"},"agentID":"..."}
         Allowed verbs: ls, cat, tail, ps, netstat, grep, node-probe, ping-peer.
         Paths must be under /borg or /tmp. No shell metacharacters.

      9. Run a network probe:
         {"req":"runNetworkProbe","envName":"myTest","probe":"peerDiscovery","node":"node-1","agentID":"..."}
         Allowed probes: peerDiscovery, bcastHello, chatPing, docHistoryShare, custom.
         Probes currently verify container-level connectivity; real P2P
         probes are a follow-up task for the Core Systems Engineer.

      10. Stop (keep sandbox):
          {"req":"stopTestEnv","envName":"myTest","agentID":"..."}

      11. Tear down (remove containers, image, sandbox):
          {"req":"tearDownTestEnv","envName":"myTest","agentID":"..."}

      12. List / status:
          {"req":"listTestEnvs","agentID":"..."}
          {"req":"envStatus","envName":"myTest","agentID":"..."}

      Supported systems are declared in /peerTree/testenv/systems.json.
      Default system: "borgAgentCell". To add another PeerTree system
      (shardTreeCell, peerPaysCell, ftreeFileMgrCell, etc.), use writeTestFile
      on a copy of systems.json (ask a human for approval before changing
      the live registry).

      Reminder: after tearDown, the sandbox is gone. Save any discoveries
      with putMemory first.
    `;
  }

  /* ============================================================
     Misc helpers
     ============================================================ */

  _requireEnv(envName, r) {
    if (!envName) { this.brain.respondEr('envName required', r); return null; }
    const env = this.envs[envName];
    if (!env) { this.brain.respondEr(`envName '${envName}' not found. Use listTestEnvs.`, r); return null; }
    return env;
  }
}

module.exports.BorgTestEnvMgr = BorgTestEnvMgr;