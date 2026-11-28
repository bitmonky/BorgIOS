'use strict';
// Stand-in for networkWebConsole.js.
//
// cronoTreeObj.js does: const {MkyWebConsole} = require('./networkWebConsole.js');
// and then only constructs it (new MkyWebConsole(net, null, this, 'borgAgentCell')).
// That file is not in the BorgIOS repository (the installers curl it from
// admin.bitmonky.com), so this empty class lets the cell start.
// Consequence: the monitor port 13398 is NOT served in this image.
// To use the real console, read the upstream file, then put it (and whatever it
// requires) in docker/vendor/ ; vendor files override this stub at build time.
class MkyWebConsole {
  constructor() {
    this.isDockerStub = true;
  }
}
module.exports = { MkyWebConsole };
