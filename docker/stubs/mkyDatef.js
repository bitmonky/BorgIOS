'use strict';
// Stand-in for mkyDatef.js (not in the repository). shardTreeObj.js assigns it to
// `dateFormat` and never calls it (no `dateFormat(` in the file). Replace via docker/vendor/.
module.exports = function dateFormat(d) { return new Date(d).toISOString(); };