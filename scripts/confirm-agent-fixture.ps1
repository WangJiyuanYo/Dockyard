param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ApplicationId,
    [Parameter(Mandatory)][ValidateSet('save', 'rotate', 'remove', 'link', 'grant-save')][string]$Action,
    [Parameter(Mandatory)][ValidateRange(1024, 65535)][int]$Port,
    [Parameter(Mandatory)][guid]$Marker,
    [ValidateRange(0, 65535)][int]$Upstream = 0
)
$ErrorActionPreference = 'Stop'
if ($Marker -eq [guid]::Empty) { throw 'Missing QA agent marker' }
$binary = Join-Path (Split-Path -Parent $PSScriptRoot) 'qa-output\dockyard-qa.exe'
$driverId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
$title = switch ($Action) {
    'save'   { 'Dockyard · 保存常驻 Agent' }
    'rotate' { 'Dockyard · 重置 Agent 令牌' }
    'remove' { 'Dockyard · 删除常驻 Agent' }
    'link'   { 'Dockyard · 临时接入共享工具' }
    'grant-save' { 'Dockyard · 授权 Agent 工具' }
}
function Get-QaApplication {
    $application = Get-CimInstance Win32_Process -Filter "ProcessId=$ApplicationId"
    if (!$driverId -or !$application -or $application.ExecutablePath -ne $binary -or $application.ParentProcessId -ne $driverId) {
        throw 'Expected the QA binary launched by this test'
    }
    return $application
}

$started = (Get-QaApplication).CreationDate
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$scope = [System.Windows.Automation.TreeScope]::Descendants
$condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $ApplicationId)
$class = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')
for ($attempt = 0; $attempt -lt 48; $attempt++) {
    foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $condition)) {
        $dialog = $window
        if ($window.Current.ClassName -ne '#32770') { $dialog = $window.FindFirst($scope, $class) }
        if (!$dialog -or $dialog.Current.ProcessId -ne $ApplicationId -or $dialog.Current.Name -cne $title) { continue }
        $controls = $dialog.FindAll($scope, $condition)
        $lines = @($controls | ForEach-Object { $_.Current.Name -split '\r\n?|\n' })
        $names = @($lines | Where-Object { $_ -cmatch '^Agent  ' })
        $addresses = @($lines | Where-Object { $_ -cmatch '^仅本机  ' })
        if ($names.Count -ne 1 -or $names[0] -cne "Agent  dockyard-qa-$Marker" -or
            $addresses.Count -ne 1 -or $addresses[0] -cne "仅本机  127.0.0.1:$Port") {
            throw 'Unexpected QA agent name or loopback address'
        }
        if ($Action -in @('link', 'grant-save')) {
            $grants = @($lines | Where-Object { $_ -cmatch '^(逐次确认|SSH|Kubernetes)  ' })
            if ($Upstream -lt 1024 -or $grants.Count -ne 1 -or $grants[0] -cne "逐次确认  echo · http://127.0.0.1:$Upstream/mcp") {
                throw 'Unexpected QA shared tool or destination'
            }
        }
        $buttons = @($controls | Where-Object {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.ProcessId -eq $ApplicationId -and $_.Current.AutomationId -in @('1', 'CommandButton_1') -and
            $_.Current.Name -in @('确定', 'OK') -and $_.Current.IsEnabled
        })
        if ($buttons.Count -ne 1) { throw 'Expected one enabled OK button' }
        if ((Get-QaApplication).CreationDate -ne $started) { throw 'QA process changed' }
        $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    }
    Start-Sleep -Milliseconds 125
}
throw "The QA agent $Action confirmation was not found"
