param([Parameter(Mandatory)][int]$AppPid)

# Regression for plat-7.3.3 and ui-S1/S2/S4: native UI has no HTTP listener.
# Include WebView2 children so a listener there also fails the check.
$family = @($AppPid)
$processes = Get-CimInstance Win32_Process
do {
    $children = @($processes | Where-Object {
        $_.ParentProcessId -in $family -and $_.ProcessId -notin $family
    } | ForEach-Object ProcessId)
    $family += $children
} while ($children.Count -gt 0)
$listeners = @(Get-NetTCPConnection -ErrorAction Stop | Where-Object {
    $_.State -eq 'Listen' -and $_.OwningProcess -in $family
})
if ($listeners.Count) { throw "Windows shell opened a TCP listener: $listeners" }
Write-Host "No app or WebView2 TCP listener"
