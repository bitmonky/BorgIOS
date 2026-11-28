'use strict';
// Stand-in for peerCrypt.js, which shardTreeObj.js requires but which is NOT in the
// BorgIOS repository (the installer curls it from admin.bitmonky.com).
// shardTreeObj.js does `this.crypt = new pcrypt(this.shardCipher)` and never calls
// anything on it (checked: `this.crypt` appears once per cell, in the constructor;
// shard encryption uses the file-local encrypt()/decrypt() instead). So an object
// that only remembers the cipher is all that is needed. If a human-reviewed copy of
// the real file is placed in docker/vendor/, it overrides this stub at build time.
class pcrypt {
  constructor(cipher) { this.cipher = cipher; this.isDockerStub = true; }
}
module.exports = { pcrypt };