param([int]$Seconds = 10, [int]$ApplicationId = 0)
$ErrorActionPreference = 'Stop'
$application = if ($ApplicationId) { Get-Process -Id $ApplicationId } else { Get-Process -Name 'dockyard-qa' | Select-Object -First 1 }
$tree = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedgewebview2.exe' }
$processIds = @($application.Id)
do {
    $children = @($tree | Where-Object { $_.ParentProcessId -in $processIds -and $_.ProcessId -notin $processIds } | Select-Object -ExpandProperty ProcessId)
    $processIds += $children
} while ($children.Count -gt 0)
$before = Get-Process -Id $processIds
$cpu = ($before | Measure-Object -Property CPU -Sum).Sum
Start-Sleep -Seconds $Seconds
$after = Get-Process -Id $processIds
$secondsUsed = ($after | Measure-Object -Property CPU -Sum).Sum - $cpu
$privateWorkingSet = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -in $processIds } | Measure-Object -Property WorkingSetPrivate -Sum
[PSCustomObject]@{
    ProcessCount = $after.Count
    AppWorkingSetMiB = [Math]::Round(($after | Where-Object { $_.Id -eq $application.Id }).WorkingSet64 / 1MB, 1)
    TotalWorkingSetMiB = [Math]::Round(($after | Measure-Object -Property WorkingSet64 -Sum).Sum / 1MB, 1)
    PrivateWorkingSetMiB = [Math]::Round($privateWorkingSet.Sum / 1MB, 1)
    CPUPercent = [Math]::Round($secondsUsed * 100 / ($Seconds * [Environment]::ProcessorCount), 3)
} | ConvertTo-Json
