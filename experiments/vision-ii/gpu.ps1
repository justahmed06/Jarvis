# Sample the benchmark's PIDs only. Aggregate by engine, then take busiest engine.
param([int[]]$Targets)
$ErrorActionPreference='Stop'
$previous=@{}
$category=New-Object System.Diagnostics.PerformanceCounterCategory 'GPU Engine'
for ($i=0;$i -lt 70;$i++) {
  $sample=$category.ReadCategory()['Utilization Percentage']
  $current=@{}
  $engines=@{}
  foreach ($entry in $sample.Values) {
    if ($entry.InstanceName -notmatch '^pid_(\d+)_(.+)$' -or $Targets -notcontains [int]$Matches[1]) { continue }
    $key=$entry.InstanceName
    $engine=$Matches[2]
    $current[$key]=$entry.Sample
    if($previous.ContainsKey($key)) {
      $engines[$engine]+=[System.Diagnostics.CounterSample]::Calculate($previous[$key],$entry.Sample)
    }
  }
  if($engines.Count) {
    $value=($engines.Values | Measure-Object -Maximum).Maximum
    [Console]::WriteLine([int]($value*1000))
  }
  $previous=$current
  Start-Sleep -Seconds 3
}
