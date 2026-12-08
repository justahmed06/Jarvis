param([int]$GpuProcess)
$ErrorActionPreference = 'Stop'
# A process can own several GPU engines. Report its busiest engine each second.
Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval 1 -Continuous | ForEach-Object {
  $engines = $_.CounterSamples | Where-Object { $_.InstanceName -like "pid_${GpuProcess}_*" }
  if ($engines) {
    $value = ($engines | Measure-Object -Property CookedValue -Maximum).Maximum
    [Console]::WriteLine($value.ToString([Globalization.CultureInfo]::InvariantCulture))
  }
}
