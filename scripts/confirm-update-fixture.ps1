param(
    [Parameter(Mandatory)][ValidateSet('Preflight', 'Verify', 'Cancel', 'Install', 'Restart')][string]$Action,
    [string]$Version,
    [ValidateRange(1, 2147483647)][int]$ApplicationId,
    [ValidateRange(1, 2147483647)][int]$BrowserId,
    [guid]$Marker
)
$ErrorActionPreference = 'Stop'
if ($Action -in @('Install', 'Restart') -and
    ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted')) {
    throw 'Real installation is restricted to GitHub-hosted Windows runners'
}
$repository = Split-Path -Parent $PSScriptRoot
$baseline = '0.10.0'
$target = (Get-Content -Raw -LiteralPath (Join-Path $repository 'package.json') | ConvertFrom-Json).version
if ($target -cnotmatch '^\d+\.\d+\.\d+$' -or [version]$target -le [version]$baseline) { throw 'Invalid release target' }
$output = Join-Path $repository 'qa-output'
$binary = Join-Path $output 'dockyard-qa.exe'
foreach ($path in @($output, $binary)) {
    if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Refusing a redirected QA path'
    }
}
$product = [Diagnostics.FileVersionInfo]::GetVersionInfo($binary)
if ($product.ProductName -cne 'Dockyard' -or $product.ProductVersion -cnotin @($baseline, $target) -or
    $product.FileVersion -cne $product.ProductVersion) { throw 'Unexpected Dockyard QA executable version' }
if ($Action -eq 'Preflight') {
    if (Get-CimInstance Win32_Process -Filter "Name='dockyard-qa.exe'" | Where-Object { $_.ExecutablePath -eq $binary }) {
        throw 'The QA executable is already running'
    }
    return $product.ProductVersion
}
if (!$ApplicationId -or !$Marker -or $Marker -eq [guid]::Empty -or $product.ProductVersion -cne $Version) {
    throw 'Missing or mismatched QA process identity'
}
$driverId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
$browserMarker = '(?:^|[\s"])--dockyard-update-qa=' + $Marker + '(?:[\s"]|$)'
function Get-QaApplication {
    $webview = Get-CimInstance Win32_Process -Filter "ProcessId=$BrowserId"
    if ($webview.Name -ine 'msedgewebview2.exe' -or $webview.CommandLine -cnotmatch $browserMarker) {
        throw 'Expected the marked WebView2 browser'
    }
    $application = Get-CimInstance Win32_Process -Filter "ProcessId=$($webview.ParentProcessId)"
    if (!$application -or $application.ExecutablePath -ine $binary -or $application.CreationDate -gt $webview.CreationDate) {
        throw 'Unexpected WebView2 host'
    }
    if ($Action -eq 'Restart') {
        if ($Version -cne $target -or $application.ProcessId -eq $ApplicationId -or $application.ParentProcessId -ne $ApplicationId) {
            throw 'Expected the new process started by the original QA application'
        }
    } elseif (!$driverId -or $application.ProcessId -ne $ApplicationId -or $application.ParentProcessId -ne $driverId) {
        throw 'Expected the QA child of this test driver'
    }
    return $application
}

if (!$BrowserId) {
    if ($Action -notin @('Verify', 'Restart')) { throw 'Missing browser PID for native confirmation' }
    $deadline = [DateTime]::UtcNow.AddSeconds(40)
    $backoff = 100
    do {
        $hostId = $ApplicationId
        if ($Action -eq 'Verify' -and !(Get-Process -Id $ApplicationId -ErrorAction SilentlyContinue)) {
            throw "QA process $ApplicationId exited before WebView2 became ready"
        }
        if ($Action -eq 'Restart') {
            $hosts = @(Get-CimInstance Win32_Process -Filter "Name='dockyard-qa.exe' AND ParentProcessId=$ApplicationId" |
                Where-Object { $_.ExecutablePath -ieq $binary })
            if ($hosts.Count -gt 1) { throw 'Ambiguous restarted application' }
            $hostId = $hosts.ProcessId
        }
        if ($hostId) {
            $browsers = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$hostId" |
                Where-Object { $_.CommandLine -cmatch $browserMarker })
            if ($browsers.Count -gt 1) { throw 'Ambiguous WebView2 browser' }
            if ($browsers.Count -eq 1) {
                $BrowserId = $browsers[0].ProcessId
                $filter = "OwningProcess=$BrowserId AND State=2 AND LocalAddress='127.0.0.1'"
                $listeners = @(Get-CimInstance -Namespace 'root/StandardCimv2' -ClassName MSFT_NetTCPConnection -Filter $filter)
                if ($listeners.Count -gt 1) { throw 'Ambiguous WebView2 loopback listener' }
                if ($listeners.Count -eq 1) {
                    $null = Get-QaApplication
                    return $listeners[0].LocalPort
                }
            }
        }
        Start-Sleep -Milliseconds $backoff
        $backoff = [Math]::Min($backoff * 2, 1000)
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($hostId) {
        $process = Get-Process -Id $hostId -ErrorAction SilentlyContinue
        $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$hostId"
        [Console]::Error.WriteLine("QA session=$($process.SessionId), responding=$($process.Responding), children=$($children.Name -join ',')")
    }
    throw "Timed out waiting for WebView2: host=$hostId, marked browsers=$($browsers.Count), listeners=$($listeners.Count)"
}
$application = Get-QaApplication
if ($Action -in @('Verify', 'Restart')) { return $application.ProcessId }
if ($Version -cne $baseline) { throw 'Only the baseline QA build may open an update prompt' }
$installation = '安装 Dockyard ' + [regex]::Escape($target) + '(?![0-9A-Za-z_.+-])'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$scope = [System.Windows.Automation.TreeScope]::Descendants
$owner = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $ApplicationId)
$class = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')
function Get-UpdateButtonLabel($button) {
    return ($button.Current.Name -replace '&', '' -replace '\s*\([A-Za-z]\)$', '').Trim()
}
$observed = 'no dialog'
for ($attempt = 0; $attempt -lt 80; $attempt++) {
    foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $owner)) {
        $dialog = $window
        if ($window.Current.ClassName -ne '#32770') { $dialog = $window.FindFirst($scope, $class) }
        if (!$dialog -or $dialog.Current.ProcessId -ne $ApplicationId -or $dialog.Current.Name -cne 'Dockyard 更新') { continue }
        $controls = $dialog.FindAll($scope, $owner)
        $text = ($controls | ForEach-Object { $_.Current.Name }) -join "`n"
        if ($text -cnotmatch $installation -or $text -cnotmatch '免安装版将原位更新') {
            throw 'Unexpected QA update target or installation method'
        }
        $buttons = @($controls | Where-Object {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.IsEnabled
        })
        $cancel = @($buttons | Where-Object {
            (Get-UpdateButtonLabel $_) -in @('取消', 'Cancel') -and $_.Current.AutomationId -notin @('1', 'CommandButton_1')
        })
        $confirm = @($buttons | Where-Object {
            (Get-UpdateButtonLabel $_) -in @('确定', 'OK') -and $_.Current.AutomationId -notin @('2', 'CommandButton_2')
        })
        if ($cancel.Count -ne 1 -or $confirm.Count -ne 1) {
            $observed = ($buttons | ForEach-Object { "$($_.Current.AutomationId)=$($_.Current.Name)" }) -join ', '
            continue
        }
        if ((Get-QaApplication).CreationDate -ne $application.CreationDate) { throw 'QA process changed' }
        $button = if ($Action -eq 'Install') { $confirm[0] } else { $cancel[0] }
        $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    }
    Start-Sleep -Milliseconds 125
}
throw "Expected one Cancel and one OK button in the QA update dialog. Observed: $observed"
