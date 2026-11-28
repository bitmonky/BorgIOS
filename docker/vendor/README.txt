Optional. Files placed here (*.js) are copied over /opt/borgios/app at build time
and override the stubs in docker/stubs/.

Only put a file here after a human has read it as text. Do not download it in the
Dockerfile. The upstream files peerTree.js needs but this repository lacks are
networkWebConsole.js (and whatever it requires, for example bitWebMoniter.js).
Keep a SHA-256 of each file next to it if you commit them.
