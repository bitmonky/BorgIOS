# End-to-end proof of the connection guard on a disposable compose project (borgtest).
# Builds borgtest-node:e2e and borgtest-db:e2e, starts n1 + n2 + two query containers on
# 203.0.113.0/24, checks who may reach the console and receptor, then removes everything it
# created (containers, volumes, network, the two image tags). It never touches the `borgios`
# project: other names, other network, other volumes, other image tags.
#   powershell -File docker\tests\e2e\run.ps1 [-Keep]
param([switch]$Keep)
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$compose = @('compose', '-p', 'borgtest', '-f', (Join-Path $here 'docker-compose.e2e.yml'))
$script:fail = 0

function Show($label, $ok, $detail) {
  if ($ok) { Write-Host ("PASS  " + $label + "  |  " + $detail) } else { Write-Host ("FAIL  " + $label + "  |  " + $detail); $script:fail++ }
}
# Run console.js / probe.js inside a client container; returns the text printed.
function Ask($from, $script, $host_, $what) {
  $a = @('exec', $from, 'node', "/opt/borgios/bin/$script", $host_)
  if ($what) { $a += $what }
  ((& docker @a 2>&1 | ForEach-Object { "$_" }) | Out-String).Trim()
}
function WaitHealthy($name, $secs) {
  $end = (Get-Date).AddSeconds($secs)
  while ((Get-Date) -lt $end) {
    if ((& docker inspect --format '{{.State.Health.Status}}' $name 2>$null) -eq 'healthy') { return $true }
    Start-Sleep -Seconds 3
  }
  return $false
}

Write-Host "== docker ps before"; docker ps --format '{{.ID}} {{.Names}} {{.Status}}'
try {
  & docker @compose build
  & docker @compose up -d db n1 n2 friend outsider
  Show 'n1 healthy' (WaitHealthy 'borgtest-n1' 240) ''
  Show 'n2 healthy' (WaitHealthy 'borgtest-n2' 240) ''

  # Wait for the tree to have two nodes (n2 joined n1), asked through the allowed "monitor host".
  $end = (Get-Date).AddSeconds(150); $joined = $false
  while ((Get-Date) -lt $end -and -not $joined) {
    $r = Ask 'borgtest-friend' 'console.js' '203.0.113.11' 'getNode'
    if ($r -match 'tree size: 2') { $joined = $true } else { Start-Sleep -Seconds 5 }
  }
  Show 'n2 joined n1 (tree size 2)' $joined $r

  Write-Host "== n1 (root; extra = friend; seed empty; n2 only in its live table)"
  $r = Ask 'borgtest-friend' 'console.js' '203.0.113.11' 'getNode';   Show 'friend -> n1 console (BORG_ALLOW_EXTRA)' ($r -match 'http status: 200') $r
  $r = Ask 'borgtest-outsider' 'console.js' '203.0.113.11' 'getNode'; Show 'outsider -> n1 console is dropped' ($r -match 'connection closed') $r
  $r = Ask 'borgtest-outsider' 'probe.js' '203.0.113.11';             Show 'outsider -> n1 receptor is dropped' ($r -match 'probe failed') $r
  $r = Ask 'borgtest-n2' 'console.js' '203.0.113.11' 'getNode';       Show 'n2 (live peer only) -> n1 console is dropped' ($r -match 'connection closed') $r
  $r = Ask 'borgtest-n2' 'probe.js' '203.0.113.11';                   Show 'n2 (live peer) -> n1 receptor answers' ($r -match 'http status: 200') ($r -split "`n")[0]
  $r = Ask 'borgtest-n1' 'console.js' '127.0.0.1' 'getNode';         Show 'n1 -> own console on loopback' ($r -match 'http status: 200') $r

  Write-Host "== n2 (seed = n1)"
  $r = Ask 'borgtest-n1' 'console.js' '203.0.113.12' 'getNode';       Show 'n1 (seed of n2) -> n2 console answers' ($r -match 'http status: 200') $r
  $r = Ask 'borgtest-friend' 'console.js' '203.0.113.12' 'getNode';   Show 'friend (extra of n1 only) -> n2 console is dropped' ($r -match 'connection closed') $r
  $r = Ask 'borgtest-outsider' 'console.js' '203.0.113.12' 'getNode'; Show 'outsider -> n2 console is dropped' ($r -match 'connection closed') $r

  Write-Host "== list refresh without restart (n2 seed file rewritten from inside)"
  $started = (& docker inspect --format '{{.State.StartedAt}}' borgtest-n2)
  '[{"ip":"203.0.113.11"},{"ip":"203.0.113.50"}]' | docker exec -i borgtest-n2 sh -c 'cat > /peerTree/keys/borg-trusted-peers.json'
  Start-Sleep -Seconds 8
  $r = Ask 'borgtest-outsider' 'console.js' '203.0.113.12' 'getNode'; Show 'outsider admitted after the seed file gained its address' ($r -match 'http status: 200') $r
  '[{"ip":"203.0.113.11"}]' | docker exec -i borgtest-n2 sh -c 'cat > /peerTree/keys/borg-trusted-peers.json'
  Start-Sleep -Seconds 8
  $r = Ask 'borgtest-outsider' 'console.js' '203.0.113.12' 'getNode'; Show 'outsider dropped again after it was removed' ($r -match 'connection closed') $r
  Show 'n2 was not restarted' ((& docker inspect --format '{{.State.StartedAt}}' borgtest-n2) -eq $started) $started

  Write-Host "== guard log lines"
  (& docker logs borgtest-n1 2>&1 | Select-String 'borgios-guard') | Select-Object -First 8 | ForEach-Object { $_.Line }
  (& docker logs borgtest-n2 2>&1 | Select-String 'borgios-guard') | Select-Object -First 8 | ForEach-Object { $_.Line }
  $n = @(& docker logs borgtest-n1 2>&1 | Select-String 'refused 203.0.113.50 on console').Count
  Show 'n1 logged the outsider refusal once per window' ($n -ge 1 -and $n -le 2) "lines=$n"
}
finally {
  if (-not $Keep) {
    & docker @compose down -v --remove-orphans
    & docker rmi borgtest-node:e2e borgtest-db:e2e
  }
}
Write-Host "== docker ps after"; docker ps --format '{{.ID}} {{.Names}} {{.Status}}'
if ($script:fail) { Write-Host "$($script:fail) check(s) FAILED"; exit 1 } else { Write-Host 'all checks passed' }


