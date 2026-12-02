param(
    [Parameter(Mandatory)] [int] $AppProcess,
    [ValidateRange(2, 10)] [int] $Seconds = 2
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$processes = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' OR ProcessId=$AppProcess")
$ids = [System.Collections.Generic.HashSet[int]]::new()
$null = $ids.Add($AppProcess)
do {
    $previous = $ids.Count
    foreach ($process in $processes) {
        if ($ids.Contains([int]$process.ParentProcessId)) {
            $null = $ids.Add([int]$process.ProcessId)
        }
    }
} while ($ids.Count -gt $previous)

function Get-Snapshot {
    $result = @{}
    foreach ($process in @(Get-Process -Id ([int[]]$ids) -ErrorAction SilentlyContinue)) {
        $result[$process.Id] = @{
            Cpu = $process.TotalProcessorTime.TotalSeconds
            WorkingSet = $process.WorkingSet64
        }
    }
    $result
}

$watch = [Diagnostics.Stopwatch]::StartNew()
$start = Get-Snapshot
Start-Sleep -Seconds $Seconds
$end = Get-Snapshot
$elapsed = $watch.Elapsed.TotalSeconds
$cpu = 0
$memory = 0
foreach ($id in $end.Keys) {
    $memory += $end[$id].WorkingSet
    if ($start.ContainsKey($id)) {
        $cpu += $end[$id].Cpu - $start[$id].Cpu
    }
}

$engines = @{}
$gpuAvailable = $false
try {
    foreach ($item in @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine)) {
        if ($item.Name -match '^pid_(\d+)_(.*)$' -and $ids.Contains([int]$Matches[1])) {
            $engine = $Matches[2]
            $engines[$engine] += $item.UtilizationPercentage
        }
    }
    $gpuAvailable = $true
} catch {
    $gpuAvailable = $false
}

$videoMemory = $null
try {
    $videoMemory = 0
    foreach ($item in @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory)) {
        if ($item.Name -match '^pid_(\d+)_' -and $ids.Contains([int]$Matches[1])) {
            $videoMemory += $item.DedicatedUsage
        }
    }
} catch {
    $videoMemory = $null
}

[pscustomobject]@{
    processes = $end.Count
    cpuMachinePercent = [Math]::Round(100 * $cpu / ( $elapsed * [Environment]::ProcessorCount ), 2)
    workingSetMiB = [Math]::Round($memory / 1MB, 1)
    busiestGpuEnginePercent = $(if ($gpuAvailable) {
        [Math]::Round([double](($engines.Values | Measure-Object -Maximum).Maximum), 1)
    })
    dedicatedGpuMiB = $(if ($null -ne $videoMemory) { [Math]::Round($videoMemory / 1MB, 1) })
} | ConvertTo-Json -Compress
