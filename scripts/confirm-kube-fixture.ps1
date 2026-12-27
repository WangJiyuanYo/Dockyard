param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ApplicationId,
    [Parameter(Mandatory)][guid]$Marker,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$ConfigHash,
    [Parameter(Mandatory)][ValidateRange(1, 65535)][int]$Port,
    [ValidateRange(1, 65535)][int]$SecondPort,
    [switch]$Manual,
    [ValidateSet('restart','scale')][string]$Operation,
    [ValidateSet('initial','final','cancel')][string]$Step
)
$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$binary = Join-Path $repository 'qa-output\dockyard-qa.exe'
$kubectl = Join-Path $repository 'release\tools\kubectl.exe'
$directory = Join-Path ([IO.Path]::GetTempPath()) "dockyard-qa-kube-$Marker"
$config = Join-Path $directory 'config'
$driverId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId

function Get-QaApplication {
    $application = Get-CimInstance Win32_Process -Filter "ProcessId=$ApplicationId"
    if (!$application -or $application.ExecutablePath -ne $binary -or $application.ParentProcessId -ne $driverId) {
        throw 'Expected the QA binary launched by this driver'
    }
    return $application
}

function Assert-KubeFixture([string]$Message) {
    if (!$Operation) {
        $mode = if ($Manual) { '手动模式' } else { '自动匹配已开启' }
        if (!$Message.Contains($mode)) { throw 'Unexpected Kubernetes client selection mode' }
        $paths = @($Message -split '\r?\n' | Where-Object { $_ -match '[A-Za-z]:\\' })
        if ($paths.Count -ne 2 -or $paths[0] -cne $kubectl -or $paths[1] -cne $config) {
            throw 'Unexpected Kubernetes connection paths'
        }
    } else {
        if (!$Step -or !$SecondPort -or $Manual -or $Marker -eq [guid]::Empty) { throw 'Invalid operations fixture' }
        $expectedCommand = if ($Operation -eq 'restart') { 'kubectl rollout restart deployment/dockyard-api' } else { 'kubectl scale deployment/dockyard-api --replicas=3' }
        $expectedScope = @("目标　k2 · QA-$Marker",'环境　Production','集群　dockyard-qa','上下文　dockyard-qa','命名空间　default',$expectedCommand)
        $actual = @($Message -split '\r?\n' | Where-Object { $_ -match '^(目标　|环境　|集群　|上下文　|命名空间　|kubectl )' })
        if (($actual -join "`n") -cne ($expectedScope -join "`n")) { throw 'Unexpected Kubernetes change destination or command' }
        $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
        foreach ($listenerPort in @($Port, $SecondPort)) {
            if (!$listeners.Where({ $_.Address.ToString() -eq '127.0.0.1' -and $_.Port -eq $listenerPort }).Count) { throw 'Missing Kubernetes fixture listener' }
        }
    }
    foreach ($path in @($binary, $kubectl, $config, $directory, (Join-Path $repository 'qa-output'),
            (Join-Path $repository 'release'), (Join-Path $repository 'release\tools'))) {
        if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'Unexpected redirected fixture path'
        }
    }
    $endpoints = [ordered]@{}
    if ($SecondPort) {
        if ($SecondPort -eq $Port) { throw 'Expected distinct loopback listeners' }
        $endpoints['dockyard-qa-120'] = "http://127.0.0.1:$Port/clusters/qa-120"
        $endpoints['dockyard-qa'] = "http://127.0.0.1:$SecondPort"
    } else {
        $endpoints['dockyard-qa'] = "http://127.0.0.1:$Port"
    }
    $expected = [ordered]@{
        apiVersion = 'v1'
        kind = 'Config'
        clusters = @(foreach ($name in $endpoints.Keys) {
            [ordered]@{ name = $name; cluster = @{ server = $endpoints[$name] } }
        })
        contexts = @(foreach ($name in $endpoints.Keys) {
            [ordered]@{ name = $name; context = [ordered]@{ cluster = $name; namespace = 'default' } }
        })
        'current-context' = @($endpoints.Keys)[0]
        users = @()
    }
    $bytes = [IO.File]::ReadAllBytes($config)
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) -ne $ConfigHash -or
        [Text.Encoding]::UTF8.GetString($bytes) -cne ($expected | ConvertTo-Json -Depth 6 -Compress)) {
        throw 'Expected the exact anonymous loopback kubeconfig created by this driver'
    }
}

$title = 'Dockyard · 信任 Kubernetes 连接'
$button = '信任并连接'
if ($Operation) {
    $title = if ($Step -eq 'initial') { 'Dockyard · 确认 MCP 集群变更' } else { 'Dockyard · 再次确认生产变更' }
    $button = if ($Step -eq 'cancel') { '取消' } elseif ($Step -eq 'final') { '确认生产变更' } elseif ($Operation -eq 'scale') { '调整副本数' } else { '重启部署' }
}
$started = (Get-QaApplication).CreationDate
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$scope = [System.Windows.Automation.TreeScope]::Descendants
$condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $ApplicationId)
$class = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children, $condition)) {
        $dialog = $window
        if ($window.Current.ClassName -ne '#32770') { $dialog = $window.FindFirst($scope, $class) }
        if (!$dialog -or $dialog.Current.ProcessId -ne $ApplicationId -or $dialog.Current.Name -cne $title) { continue }
        $controls = $dialog.FindAll($scope, $condition)
        $message = ($controls | ForEach-Object { $_.Current.Name }) -join "`n"
        $buttons = @($controls | Where-Object {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.ProcessId -eq $ApplicationId -and $_.Current.Name -ceq $button -and $_.Current.IsEnabled
        })
        if ($buttons.Count -ne 1) { throw "Expected one $button button" }
        if ((Get-QaApplication).CreationDate -ne $started) { throw 'QA process changed' }
        Assert-KubeFixture $message
        $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    }
    Start-Sleep -Milliseconds 125
}
throw 'The QA Kubernetes fixture confirmation was not found'
