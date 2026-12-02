Optional. Files placed here (*.js) are copied over /opt/borgios/app at build time
and override the stubs in docker/stubs/ (peerCrypt, mkyDatef, addslashes, which shardTreeCell
requires and the repository lacks).

Only put a file here after a human has read it as text. Do not download it in the
Dockerfile. Keep a SHA-256 of each file next to it if you commit them.
