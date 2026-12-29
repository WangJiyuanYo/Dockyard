param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ApplicationId,
    [Parameter(Mandatory)][ValidateSet('kube', 'kube120', 'operations', 'connect', 'share', 'echo', 'ports', 'sshJava', 'sshFull', 'sshDocker', 'sshMulti', 'httpMcp', 'httpMcpWrite')][string]$Action,
    [ValidateRange(0, 65535)][int]$Port = 0,
    [guid]$Marker = [guid]::Empty,
    [ValidateRange(0, 65535)][int]$SecondPort = 0
)
$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$binary = Join-Path $repository 'qa-output\dockyard-qa.exe'
$driverId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
$address = "http://127.0.0.1:$Port/mcp"
$project = Split-Path -Leaf $repository
function Get-QaApplication {
    $application = Get-CimInstance Win32_Process -Filter "ProcessId=$ApplicationId"
    if (!$application -or $application.ExecutablePath -ne $binary -or $application.ParentProcessId -ne $driverId) {
        throw 'Expected the QA binary launched by this test'
    }
    return $application
}

$requireListener = $Action -in @('connect', 'echo', 'share', 'sshJava', 'sshFull', 'sshDocker', 'sshMulti', 'httpMcp', 'httpMcpWrite')
if ($requireListener -and $Port -lt 1024) { throw 'Missing test listener' }
$title = 'Dockyard · 确认开启 MCP 共享'
$expected = switch ($Action) {
    'sshJava' { "SSH  s1 · 主机 127.0.0.1:$Port · 用户 dockyard-qa（只读查询与刷新：Java 名称、PID 和端口）" }
    'sshFull' {
        '本机端口查询  地址、协议、进程名及 PID'
        "SSH  s1 · 主机 127.0.0.1:$Port · 用户 dockyard-qa（只读查询与刷新：Java 名称、PID 和端口，应用、工作目录和 Java 完整路径，Docker 容器、镜像、状态、端口、网络、Compose 和版本）"
    }
    'sshDocker' { "SSH  s1 · 主机 127.0.0.1:$Port · 用户 dockyard-qa（只读查询与刷新：Docker 容器、镜像、状态、端口、网络、Compose 和版本）" }
    'sshMulti' {
        if ($SecondPort -lt 1024 -or $SecondPort -eq $Port) { throw 'Expected two distinct loopback listeners' }
        "SSH  s1 · 主机 127.0.0.1:$Port · 用户 dockyard-qa（只读查询与刷新：Java 名称、PID 和端口）"
        "SSH  s2 · 主机 127.0.0.1:$SecondPort · 用户 dockyard-qa（只读查询与刷新：Docker 容器、镜像、状态、端口、网络、Compose 和版本）"
    }
    'httpMcp' {
        "HTTP h1 · QA 读取 · GET http://127.0.0.1:$Port/v1/echo · 继承环境凭据（状态与脱敏正文）"
        "HTTP h2 · QA 写入 · POST http://127.0.0.1:$Port/v1/create · 继承环境凭据（仅状态和耗时）"
    }
    'httpMcpWrite' {
        $title = 'Dockyard · 确认 MCP HTTP 调用'
        'h2 · QA 写入'
        "POST http://127.0.0.1:$Port/v1/create · 继承环境凭据"
    }
    'kube' { 'Kubernetes  k1 · 连接 1 · Local · 集群 dockyard-qa · dockyard-qa / default（Pods、Deployments、Services 宽表，包括地址）' }
    'kube120' { 'Kubernetes  k1 · 连接 1 · Dev · 集群 dockyard-qa-120 · dockyard-qa-120 / default（Pods、Deployments、Services 宽表，包括地址）' }
    'operations' {
        if ($Marker -eq [guid]::Empty) { throw 'Missing operations fixture marker' }
        'Kubernetes  k1 · 连接 1 · Test · 集群 dockyard-qa-120 · dockyard-qa-120 / default（Pods、Deployments、Services 宽表，包括地址）'
        "Kubernetes  k2 · QA-$Marker · Production · 集群 dockyard-qa · dockyard-qa / default（Pods、Deployments、Services 宽表，包括地址；命名空间诊断、日志、事件、详情、镜像及发布状态，可能含敏感数据；集群全部命名空间及节点；重启及扩缩容，生产变更每次确认两次）"
    }
    'ports' { '本机端口查询  地址、协议、进程名及 PID' }
    'share' {
        "项目摘要  $project · Local（名称、环境、技术栈、Git 分支、提交及改动数）"
        '本机端口查询  地址、协议、进程名及 PID'
        "逐次确认  echo · $address"
    }
    'connect' {
        $title = 'Dockyard · 信任此 MCP 服务？'
        "地址  $address"
        '自定义请求头（值已隐藏）'
    }
    'echo' {
        if ($Marker -eq [guid]::Empty) { throw 'Missing test marker' }
        $title = 'Dockyard · 确认转发 MCP 调用'
        "程序或地址  $address"
        '工具  echo'
        "参数  {`"message`":`"$Marker`"}"
    }
}
if ($requireListener) {
    $listener = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if (!$listener.Where({ $_.Address.ToString() -eq '127.0.0.1' -and $_.Port -eq $Port }).Count) { throw 'Missing loopback listener' }
    if ($Action -eq 'sshMulti' -and !$listener.Where({ $_.Address.ToString() -eq '127.0.0.1' -and $_.Port -eq $SecondPort }).Count) {
        throw 'Missing second loopback listener'
    }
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
        $lines = @($controls | ForEach-Object { $_.Current.Name -split '\r?\n' } | ForEach-Object { $_.Trim() })
        if ($Action -notin @('connect', 'echo', 'httpMcpWrite') -and $lines -cnotcontains '仅本机  127.0.0.1 · 端口 自动分配') {
            throw 'Unexpected listener address'
        }
        $details = @($lines | Where-Object { $_ -cmatch '^(项目摘要  |本机端口查询  |Kubernetes  |SSH  |HTTP h|h2 · |POST http:|逐次确认  |地址  |自定义请求头|程序或地址  |工具  |参数  )' })
        if (($details -join "`n") -cne ($expected -join "`n")) { throw "Unexpected QA scope for $Action" }
        $buttons = @($controls | Where-Object {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.ProcessId -eq $ApplicationId -and $_.Current.AutomationId -in @('1', 'CommandButton_1') -and
            $_.Current.Name -in @('确定', 'OK') -and $_.Current.IsEnabled
        })
        if ($buttons.Count -ne 1) {
            $available = $controls | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button } |
                ForEach-Object { "$($_.Current.AutomationId) $($_.Current.Name)" }
            throw "Expected one OK button. Found $available"
        }
        if ((Get-QaApplication).CreationDate -ne $started) { throw 'QA process changed' }
        $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    }
    Start-Sleep -Milliseconds 125
}
throw "The QA $Action confirmation was not found"
