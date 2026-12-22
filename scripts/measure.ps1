<#
.SYNOPSIS
    Lightweight CPU and working-set benchmark of a process tree.

.DESCRIPTION
    Samples a root process and all of its descendants for a fixed window and reports
    CPU time consumed during the window and working-set memory (average, peak, end).

    With no -RootId, the script looks for exactly one running instance of
    lazy-desktop.exe and measures it. Pass -RootId <pid> to measure any other
    process (or to disambiguate when several instances are running).

    Descendants are resolved from Win32_Process ParentProcessId chains. For a
    lazy-desktop root, msedgewebview2.exe processes whose command line carries
    --webview-exe-name=lazy-desktop(.exe) are also included even if their parent
    chain was broken/reparented, together with their own descendants. WebView2
    processes already under another live lazy-desktop.exe instance are excluded.

    Requires Windows PowerShell 5.1 (no PowerShell 7 features).

.PARAMETER Seconds
    Measurement window in seconds. Default: 5.

.PARAMETER RootId
    PID of the root process to measure. Default: 0 = auto-detect the single
    running lazy-desktop instance.

.PARAMETER Interval
    Sampling interval in seconds. Default: 0.5.

.PARAMETER Name
    Process name used for auto-detection when -RootId is not given.
    Default: lazy-desktop.

.PARAMETER Json
    Emit a JSON object instead of the human-readable report.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\measure.ps1

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\measure.ps1 -RootId 1234 -Seconds 10 -Json

.NOTES
    CPU percentages are derived from CPU time deltas:
      CpuPercentOneCore = delta CPU seconds / window seconds * 100 (can exceed 100)
      CpuPercentMachine = delta CPU seconds / (window seconds * logical CPUs) * 100
    A process that appears mid-window is picked up at the end-of-window tree
    refresh; a short-lived child that is born and dies entirely between two tree
    snapshots is not counted. Working-set figures are committed-memory sums,
    not private bytes.
#>
[CmdletBinding()]
param(
    [ValidateRange(0.1, 3600)]
    [double]$Seconds = 5,

    [ValidateRange(0, [int]::MaxValue)]
    [int]$RootId = 0,

    [ValidateRange(0.05, 60)]
    [double]$Interval = 0.5,

    [string]$Name = 'lazy-desktop',

    [switch]$Json
)

$ErrorActionPreference = 'Stop'

function Get-Role {
    param([int]$ProcessId, [int]$RootProcessId, [string]$ProcessName)
    if ($ProcessId -eq $RootProcessId) { return 'root' }
    if ($ProcessName -ieq 'msedgewebview2.exe') { return 'webview2' }
    return 'child'
}

function Get-ProcessTree {
    # One CIM query: process list with parent links and command lines.
    param([int]$RootProcessId, [string]$RootBaseName)

    $all = @(Get-CimInstance -ClassName Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine)
    $byPid = @{}
    $children = @{}
    foreach ($p in $all) {
        $procId = [int]$p.ProcessId
        $byPid[$procId] = $p
        $parentId = [int]$p.ParentProcessId
        if (-not $children.ContainsKey($parentId)) {
            $children[$parentId] = New-Object System.Collections.ArrayList
        }
        [void]$children[$parentId].Add($procId)
    }

    $selected = @{}
    $queue = New-Object System.Collections.Queue
    if ($byPid.ContainsKey($RootProcessId)) {
        $selected[$RootProcessId] = $true
        $queue.Enqueue($RootProcessId)
    }

    # WebView2 normally forms a subtree under the app:
    # lazy-desktop.exe -> msedgewebview2.exe (browser) -> renderer/gpu/utility.
    # If a WebView2 process was reparented, attribute it by --webview-exe-name, unless it
    # already belongs to the tree of another live lazy-desktop.exe instance.
    if ($RootBaseName -ieq 'lazy-desktop') {
        $claimedByOther = @{}
        foreach ($p in $all) {
            if ($p.Name -ine 'lazy-desktop.exe') { continue }
            $otherRoot = [int]$p.ProcessId
            if ($otherRoot -eq $RootProcessId) { continue }
            $otherQueue = New-Object System.Collections.Queue
            $otherQueue.Enqueue($otherRoot)
            while ($otherQueue.Count -gt 0) {
                $o = [int]$otherQueue.Dequeue()
                if ($claimedByOther.ContainsKey($o)) { continue }
                $claimedByOther[$o] = $true
                if ($children.ContainsKey($o)) {
                    foreach ($k in $children[$o]) { $otherQueue.Enqueue([int]$k) }
                }
            }
        }
        foreach ($p in $all) {
            if ($p.Name -ine 'msedgewebview2.exe' -or -not $p.CommandLine) { continue }
            $wvId = [int]$p.ProcessId
            if ($claimedByOther.ContainsKey($wvId)) { continue }
            $m = [regex]::Match([string]$p.CommandLine, '--webview-exe-name=(?:"([^"]+)"|([^\s"]+))')
            if (-not $m.Success) { continue }
            if ($m.Groups[1].Success) { $owner = $m.Groups[1].Value } else { $owner = $m.Groups[2].Value }
            $ownerBase = [System.IO.Path]::GetFileNameWithoutExtension($owner)
            if ($ownerBase -ine $RootBaseName) { continue }
            if (-not $selected.ContainsKey($wvId)) {
                $selected[$wvId] = $true
                $queue.Enqueue($wvId)
            }
        }
    }

    while ($queue.Count -gt 0) {
        $current = [int]$queue.Dequeue()
        if (-not $children.ContainsKey($current)) { continue }
        foreach ($childId in $children[$current]) {
            if (-not $selected.ContainsKey($childId)) {
                $selected[$childId] = $true
                $queue.Enqueue($childId)
            }
        }
    }

    $rows = New-Object System.Collections.ArrayList
    foreach ($procId in @($selected.Keys)) {
        if (-not $byPid.ContainsKey($procId)) { continue }
        $p = $byPid[$procId]
        [void]$rows.Add([pscustomobject]@{
            Id          = $procId
            ParentId    = [int]$p.ParentProcessId
            Name        = [string]$p.Name
            CommandLine = [string]$p.CommandLine
        })
    }
    return $rows
}

function Update-Sample {
    # Refresh CPU/working set for every tracked process; returns the live working-set sum.
    param([hashtable]$Track)

    $sumWs = 0.0
    $live = 0
    foreach ($rec in @($Track.Values)) {
        $proc = Get-Process -Id $rec.Id -ErrorAction SilentlyContinue
        if ($null -eq $proc) { continue }
        try {
            $cpuNow = $proc.TotalProcessorTime.TotalSeconds
            $wsNow = [double]$proc.WorkingSet64
        } catch {
            continue
        }
        if ($null -eq $rec.StartCpu) {
            $rec.StartCpu = $cpuNow
        }
        $rec.LastCpu = $cpuNow
        $rec.LastWs = $wsNow
        if ($wsNow -gt $rec.MaxWs) { $rec.MaxWs = $wsNow }
        $rec.SumWs += $wsNow
        $rec.Observations += 1
        $sumWs += $wsNow
        $live += 1
    }
    return [pscustomobject]@{ WsSum = $sumWs; Live = $live }
}

function New-TrackRecord {
    param($TreeRow, [int]$RootProcessId)
    return @{
        Id           = [int]$TreeRow.Id
        Name         = [string]$TreeRow.Name
        CommandLine  = [string]$TreeRow.CommandLine
        Role         = (Get-Role -ProcessId ([int]$TreeRow.Id) -RootProcessId $RootProcessId -ProcessName ([string]$TreeRow.Name))
        StartCpu     = $null
        LastCpu      = $null
        StartTime    = $null
        MaxWs        = 0.0
        LastWs       = 0.0
        SumWs        = 0.0
        Observations = 0
    }
}

# ---------------------------------------------------------------- locate root

if ($RootId -gt 0) {
    $rootProc = Get-Process -Id $RootId -ErrorAction SilentlyContinue
    if ($null -eq $rootProc) {
        throw "Process with PID $RootId was not found."
    }
    $rootBaseName = $rootProc.ProcessName
} else {
    $found = @(Get-Process -Name $Name -ErrorAction SilentlyContinue)
    if ($found.Count -eq 0) {
        throw "No running '$Name' process found. Start it, or pass -RootId <pid> to measure another process tree."
    }
    if ($found.Count -gt 1) {
        $pids = ($found | Sort-Object Id | ForEach-Object { $_.Id }) -join ', '
        throw "Multiple '$Name' processes are running ($pids). Pass -RootId <pid> to select one."
    }
    $RootId = [int]$found[0].Id
    $rootBaseName = [string]$found[0].ProcessName
}

# ---------------------------------------------------------------- measure

$track = @{}

# Initial tree discovery happens before the clock starts so -Seconds is the actual
# sampling window and CIM latency does not eat into it.
$tree = @(Get-ProcessTree -RootProcessId $RootId -RootBaseName $rootBaseName)
if (-not ($tree | Where-Object { $_.Id -eq $RootId })) {
    throw "Root process $RootId ($rootBaseName) exited before measurement could start."
}
foreach ($row in $tree) {
    if (-not $track.ContainsKey($row.Id)) {
        $track[$row.Id] = New-TrackRecord -TreeRow $row -RootProcessId $RootId
    }
}

$windowStart = Get-Date
$clock = [System.Diagnostics.Stopwatch]::StartNew()

$samples = 0
$wsSumTotal = 0.0
$wsPeak = 0.0
$wsEnd = 0.0

$sample = Update-Sample -Track $track
$samples++
$wsSumTotal += $sample.WsSum
$wsEnd = $sample.WsSum
if ($sample.WsSum -gt $wsPeak) { $wsPeak = $sample.WsSum }

while ($clock.Elapsed.TotalSeconds -lt $Seconds) {
    $remaining = $Seconds - $clock.Elapsed.TotalSeconds
    $nap = [Math]::Min($Interval, $remaining)
    if ($nap -lt 0.01) { $nap = 0.01 }
    Start-Sleep -Milliseconds ([int][Math]::Round($nap * 1000))

    $sample = Update-Sample -Track $track
    $samples++
    $wsSumTotal += $sample.WsSum
    $wsEnd = $sample.WsSum
    if ($sample.WsSum -gt $wsPeak) { $wsPeak = $sample.WsSum }
}

$elapsed = $clock.Elapsed.TotalSeconds
if ($elapsed -le 0) { $elapsed = 0.001 }

# Pick up processes spawned during the window, including late WebView2 children.
$endTree = @(Get-ProcessTree -RootProcessId $RootId -RootBaseName $rootBaseName)
$added = $false
foreach ($row in $endTree) {
    if ($track.ContainsKey($row.Id)) { continue }
    $proc = Get-Process -Id $row.Id -ErrorAction SilentlyContinue
    if ($null -eq $proc) { continue }
    try {
        $cpuNow = $proc.TotalProcessorTime.TotalSeconds
        $startedAt = $proc.StartTime
    } catch {
        continue
    }
    $rec = New-TrackRecord -TreeRow $row -RootProcessId $RootId
    # Started inside the window: all of its CPU belongs to the window.
    # Already running before the window: only count CPU observed from now on.
    if ($startedAt -ge $windowStart) {
        $rec.StartCpu = 0.0
    } else {
        $rec.StartCpu = $cpuNow
    }
    $track[$row.Id] = $rec
    $added = $true
}
if ($added) {
    $sample = Update-Sample -Track $track
    $samples++
    $wsSumTotal += $sample.WsSum
    $wsEnd = $sample.WsSum
    if ($sample.WsSum -gt $wsPeak) { $wsPeak = $sample.WsSum }
}

$logicalCpus = [Environment]::ProcessorCount

# ---------------------------------------------------------------- report

$rows = New-Object System.Collections.ArrayList
$totalCpu = 0.0
$webViewCount = 0
$rootName = $rootBaseName

foreach ($rec in @($track.Values)) {
    if ($rec.Observations -le 0) { continue }
    $cpuDelta = [double]$rec.LastCpu - [double]$rec.StartCpu
    if ($cpuDelta -lt 0) { $cpuDelta = 0.0 }
    $avgWs = $rec.SumWs / $rec.Observations
    $totalCpu += $cpuDelta
    if ($rec.Role -eq 'webview2') { $webViewCount++ }
    if ($rec.Id -eq $RootId) { $rootName = $rec.Name }
    [void]$rows.Add([pscustomobject][ordered]@{
        Pid                = $rec.Id
        Name               = $rec.Name
        Role               = $rec.Role
        CpuSeconds         = [Math]::Round($cpuDelta, 3)
        CpuPercentOneCore  = [Math]::Round($cpuDelta / $elapsed * 100, 2)
        WorkingSetAvgMB    = [Math]::Round($avgWs / 1MB, 2)
        WorkingSetPeakMB   = [Math]::Round($rec.MaxWs / 1MB, 2)
        WorkingSetEndMB    = [Math]::Round($rec.LastWs / 1MB, 2)
        CommandLine        = $rec.CommandLine
    })
}

$rowsSorted = @($rows | Sort-Object -Property @{ Expression = { if ($_.Pid -eq $RootId) { 0 } else { 1 } } }, @{ Expression = { $_.CpuSeconds }; Descending = $true }, @{ Expression = { $_.Pid } })

$result = [pscustomobject][ordered]@{
    RootId              = $RootId
    RootName            = $rootName
    Seconds             = [Math]::Round($elapsed, 3)
    Samples             = $samples
    IntervalSeconds     = $Interval
    LogicalProcessors   = $logicalCpus
    ProcessCount        = $rowsSorted.Count
    WebView2Count       = $webViewCount
    CpuSeconds          = [Math]::Round($totalCpu, 3)
    CpuPercentOneCore   = [Math]::Round($totalCpu / $elapsed * 100, 2)
    CpuPercentMachine   = [Math]::Round($totalCpu / ($elapsed * $logicalCpus) * 100, 2)
    WorkingSetAvgMB     = [Math]::Round($wsSumTotal / $samples / 1MB, 2)
    WorkingSetPeakMB    = [Math]::Round($wsPeak / 1MB, 2)
    WorkingSetEndMB     = [Math]::Round($wsEnd / 1MB, 2)
    Processes           = @($rowsSorted)
}

if ($Json) {
    $result | ConvertTo-Json -Depth 5
} else {
    Write-Output ("Process tree: {0} (root PID {1})" -f $result.RootName, $result.RootId)
    Write-Output ("Window: {0:N2}s, {1} samples every {2:N2}s, {3} logical CPUs" -f $result.Seconds, $result.Samples, $result.IntervalSeconds, $result.LogicalProcessors)
    Write-Output ("Processes: {0} ({1} WebView2)" -f $result.ProcessCount, $result.WebView2Count)
    Write-Output ("CPU: {0:N3} core-seconds = {1:N1}% of one core = {2:N1}% of machine" -f $result.CpuSeconds, $result.CpuPercentOneCore, $result.CpuPercentMachine)
    Write-Output ("Working set: avg {0:N1} MB, peak {1:N1} MB, end {2:N1} MB" -f $result.WorkingSetAvgMB, $result.WorkingSetPeakMB, $result.WorkingSetEndMB)
    Write-Output ""
    Write-Output ("{0,7}  {1,-24} {2,-8} {3,8} {4,7} {5,10} {6,10} {7,10}" -f 'PID', 'Name', 'Role', 'CPU(s)', 'CPU%', 'WS avg MB', 'WS peak', 'WS end')
    foreach ($row in $rowsSorted) {
        Write-Output ("{0,7}  {1,-24} {2,-8} {3,8:N3} {4,7:N1} {5,10:N1} {6,10:N1} {7,10:N1}" -f $row.Pid, $row.Name, $row.Role, $row.CpuSeconds, $row.CpuPercentOneCore, $row.WorkingSetAvgMB, $row.WorkingSetPeakMB, $row.WorkingSetEndMB)
    }
}
