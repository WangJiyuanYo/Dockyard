param(
    [int]$ApplicationId,
    [int]$FixtureId,
    [int]$Port,
    [guid]$Marker
)
$ErrorActionPreference = 'Stop'
$binary = (Resolve-Path -LiteralPath 'qa-output/dockyard-qa.exe').Path
$application = Get-CimInstance Win32_Process -Filter "ProcessId=$ApplicationId"
if ($application.ExecutablePath -ne $binary) { throw 'Expected the QA binary' }
$driverId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
if ($application.ParentProcessId -ne $driverId) { throw 'Unexpected QA parent' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$scope = [System.Windows.Automation.TreeScope]::Descendants
$condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $ApplicationId)
$class = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')
$observed = 'no dialog'
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $condition)) {
        $dialog = $window
        if ($window.Current.ClassName -ne '#32770') { $dialog = $window.FindFirst($scope, $class) }
        if (!$dialog -or $dialog.Current.ProcessId -ne $ApplicationId -or $dialog.Current.Name -ne 'Dockyard · 确认结束进程') { continue }
        $controls = $dialog.FindAll($scope, [System.Windows.Automation.Condition]::TrueCondition)
        $message = ($controls | ForEach-Object { $_.Current.Name }) -join "`n"
        $observed = ($controls | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button } | ForEach-Object { "$($_.Current.Name) [$($_.Current.AutomationId)]" }) -join ', '
        $fixture = Get-CimInstance Win32_Process -Filter "ProcessId=$FixtureId"
        if ($fixture.Name -notin @('node.exe', 'java.exe') -or $fixture.ParentProcessId -ne $driverId -or
            !$fixture.CommandLine.Contains("dockyard-qa-port-$Marker")) { throw 'Unexpected test listener' }
        if (!$message.Contains("PID $FixtureId）") -or !$message.Contains("TCP 127.0.0.1:$Port") -or
            !$message.Contains($fixture.ExecutablePath)) { throw 'Unexpected termination target' }
        foreach ($control in $controls) {
            if ($control.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
                $control.Current.ProcessId -eq $ApplicationId -and $control.Current.Name -eq '结束进程') {
                $control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                return
            }
        }
    }
    Start-Sleep -Milliseconds 125
}
throw "The QA fixture confirmation was not found. Observed $observed"
