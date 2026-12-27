param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ApplicationId,
    [Parameter(Mandatory)][guid]$Marker,
    [Parameter(Mandatory)][ValidateRange(1,65535)][int]$Port,
    [Parameter(Mandatory)][ValidatePattern('^SHA256:[A-Za-z0-9+/]{43}$')][string]$Fingerprint,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$KeyHash,
    [Parameter(Mandatory)][ValidateSet('trust','cancel','key','forget','export','inline','inline-cancel','inline-trust','inline-save','inline-reuse','erase')][string]$Action
)
$ErrorActionPreference = 'Stop'
$binary = Join-Path (Split-Path -Parent $PSScriptRoot) 'qa-output\dockyard-qa.exe'
$driverId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
$directory = Join-Path ([IO.Path]::GetTempPath()) "dockyard-qa-ssh-$Marker"
$key = Join-Path $directory 'id_test'
function Get-SshQaProcess {
    $app = Get-CimInstance Win32_Process -Filter "ProcessId=$ApplicationId"
    if (!$app -or $app.ExecutablePath -ne $binary -or $app.ParentProcessId -ne $driverId) {
        throw 'Expected the isolated QA app launched by this test'
    }
    return $app
}
function Assert-SshQaMessage([string]$Message) {
    foreach ($path in @($binary,$directory,$key)) {
        if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
    }
    if ((Get-FileHash -LiteralPath $key).Hash -ne $KeyHash) { throw 'Unexpected QA key' }
    $lines = @($Message -split '\r?\n')
    $identity = @($lines | Where-Object { $_ -match '^(主机　|用户　|指纹　|认证　|[a-z]:\\)' })
    $expected = @("主机　127.0.0.1:$Port")
    if ($Action -ne 'forget') { $expected += '用户　dockyard-qa' }
    $expected += "指纹　$Fingerprint"
    if ($Action -eq 'erase') {
        $expected = @()
        $confirmation = "忘记 dockyard-qa@127.0.0.1:$Port 的已保存凭据？不会删除本机私钥文件或主机指纹。"
        if ($lines -cnotcontains $confirmation) { throw 'Unexpected SSH credential deletion scope' }
    }
    elseif ($Action -eq 'key') { $expected += @('认证　私钥文件（仅在本机读取）',$key) }
    elseif ($Action -like 'inline*') {
        if ($Action -eq 'inline-save') { $expected += '认证　粘贴私钥' }
        elseif ($Action -eq 'inline-reuse') { $expected += '认证　已保存的私钥' }
        else { $expected += '认证　粘贴私钥（仅本次使用）' }
        if ($Action -in @('inline-save','inline-reuse') -and !$Message.Contains('Windows 账户加密保存')) { throw 'Missing credential description' }
        if ($Message.Contains($key) -or $Message -match 'PRIVATE KEY|[A-Za-z0-9+/]{60}|\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b') {
            throw 'Unexpected credential material in SSH dialog'
        }
    }
    elseif ($Action -ne 'forget') { $expected += '认证　密码' }
    if (($expected -join "`n") -cne ($identity -join "`n")) { throw 'Unexpected SSH confirmation scope' }
    $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if (!$listeners.Where({$_.Address.ToString() -eq '127.0.0.1' -and $_.Port -eq $Port}).Count) { throw 'Missing local test listener' }
}
$button = @{
    trust='信任并连接'; cancel='取消'; key='使用私钥登录'; forget='移除指纹'
    inline='使用私钥登录'; 'inline-cancel'='取消'; 'inline-trust'='信任并连接'
    'inline-save'='使用私钥登录'; 'inline-reuse'='使用私钥登录'
}[$Action]
$started = (Get-SshQaProcess).CreationDate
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
        if (!$dialog -or $dialog.Current.ProcessId -ne $ApplicationId) { continue }
        if ($Action -eq 'export') {
            if ($dialog.Current.Name -notin @('另存为','保存为','保存','Save As','Save')) { continue }
            $elements = $dialog.FindAll($scope, $condition)
            $matchesFile = $false
            foreach ($element in $elements) {
                if ($element.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit) { continue }
                $pattern = $null
                if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern) -and
                    $pattern.Current.Value -match '^dockyard-java-[0-9]{13}(\.json)?$') { $matchesFile = $true }
            }
            $cancel = @($elements | Where-Object {
                $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
                $_.Current.Name -match '^(取消|Cancel)' -and $_.Current.IsEnabled
            })
            if (!$matchesFile -or $cancel.Count -ne 1) { continue }
            if ((Get-SshQaProcess).CreationDate -ne $started) { throw 'Unexpected process' }
            $cancel[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            return
        }
        $title = if ($Action -eq 'erase') { 'Dockyard' } else { 'Dockyard · SSH' }
        if ($dialog.Current.Name -cne $title) { continue }
        $controls = $dialog.FindAll($scope, $condition)
        $message = ($controls | ForEach-Object { $_.Current.Name }) -join "`n"
        $buttons = @($controls | Where-Object {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $_.Current.ProcessId -eq $ApplicationId -and $_.Current.IsEnabled -and
            (($_.Current.Name -ceq $button -and $Action -ne 'erase') -or ($Action -eq 'erase' -and $_.Current.Name -in @('确定','OK')))
        })
        if ($buttons.Count -ne 1 -or (Get-SshQaProcess).CreationDate -ne $started) { throw 'Unexpected SSH dialog or process' }
        Assert-SshQaMessage $message
        $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    }
    Start-Sleep -Milliseconds 125
}
throw 'Missing SSH dialog in the QA application'
