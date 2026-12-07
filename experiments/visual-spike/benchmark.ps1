$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '../..')
try {
  npm.cmd run build:spike
  if ($LASTEXITCODE) { throw 'Spike build failed' }
  $variants = @('baseline','hud','glass')
  for ($round = 1; $round -le 3; $round++) {
    $env:JARVIS_SPIKE_RUN = "$round"
    for ($step = 0; $step -lt 3; $step++) {
      $variant = $variants[($round + $step - 1) % 3]
      & node_modules/.bin/electron.cmd experiments/visual-spike/host.cjs $variant --measure
      if ($LASTEXITCODE) { throw "$variant benchmark failed" }
    }
  }
} finally {
  Remove-Item Env:JARVIS_SPIKE_RUN -ErrorAction SilentlyContinue
  Pop-Location
}
