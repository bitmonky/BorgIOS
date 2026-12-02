'use strict';
// Build-time patch, run by the Dockerfile on the COPY'd /opt/borgios/app/shardTreeObj.js only
// (the file in the repository is never edited). Usage: node shard-host-length.js <file>
//
// Upstream nodeJS/src/shardTreeObj.js, receptorReqSendShardHost, the 'mkyReply' listener, tests
// `host.length` but the array declared a few lines above is `hosts`, so the first
// 'sendShardHostRes' reply throws a ReferenceError inside an event listener. Exact expression only.
//
//   broken text found   -> patch it, print a line, exit 0
//   fixed text found    -> print "already fixed upstream", exit 0 (remove this patch then)
//   neither / ambiguous -> exit 1: upstream changed in a way a human must look at
const fs = require('fs');

const BROKEN = 'if (host.length >= j.shard.maxn)';
const FIXED = 'if (hosts.length >= j.shard.maxn)';

function patch(src) {
  const nb = src.split(BROKEN).length - 1;
  const nf = src.split(FIXED).length - 1;
  if (nb === 1 && nf === 0) return { status: 'patched', text: src.replace(BROKEN, FIXED) };
  if (nb === 0 && nf === 1) return { status: 'already', text: src };
  return { status: 'unexpected', text: src, nb: nb, nf: nf };
}
exports.patch = patch;

if (require.main === module) {
  const file = process.argv[2];
  const r = patch(fs.readFileSync(file, 'utf8'));
  if (r.status === 'patched') {
    fs.writeFileSync(file, r.text);
    console.log('docker: applied shard host.length fix; remove when upstream has it');
  } else if (r.status === 'already') {
    console.log('docker: shard host.length already fixed upstream; this patch can be removed');
  } else {
    console.error('docker: ERROR shardTreeObj.js changed in an unexpected way: found ' + r.nb +
      ' x "' + BROKEN + '" and ' + r.nf + ' x "' + FIXED + '" (expected exactly one of them). ' +
      'Look at receptorReqSendShardHost in nodeJS/src/shardTreeObj.js and update or drop docker/patches/shard-host-length.js.');
    process.exit(1);
  }
}
