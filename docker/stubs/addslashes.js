'use strict';
// Stand-in for addslashes.js (not in the repository). shardTreeObj.js assigns it to a
// global and never calls it (no `addslashes(` in the file). The usual PHP semantics are
// provided in case another file calls it. Replace via docker/vendor/.
module.exports = function addslashes(s) { return String(s).replace(/[\\'"\u0000]/g, '\\$&'); };