param([int]$ApplicationId)
$ErrorActionPreference = 'Stop'
$binary = (Resolve-Path -LiteralPath 'qa-output/dockyard-qa.exe').Path
if ((Get-Process -Id $ApplicationId).Path -ne $binary) { throw 'Expected the QA binary' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DockyardQaDialog {
    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr handle, uint message, IntPtr param, IntPtr data);
}
'@
$root = [System.Windows.Automation.AutomationElement]::RootElement
$condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $ApplicationId)
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $condition)
    foreach ($window in $windows) {
        $dialog = $window
        if ($window.Current.ClassName -ne '#32770') {
            $dialog = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770'))
        }
        if (!$dialog -or $dialog.Current.ProcessId -ne $ApplicationId) { continue }
        if ($dialog.Current.Name -notin @('Dockyard · 私密空间', 'Dockyard · 信任此 MCP 服务？', 'Dockyard · 确认执行本机命令', 'Dockyard · 确认启动服务组', '确认发送 HTTP 请求', 'Dockyard · 确认结束进程', 'Dockyard · 信任 Kubernetes 连接', 'Dockyard · 确认 Kubernetes 变更', 'Dockyard · 确认开启 MCP 共享', 'Dockyard · 确认转发 MCP 调用')) { continue }
        $buttons = $dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))
        foreach ($button in $buttons) {
            if ($button.Current.Name -match '^(取消|Cancel)') {
                $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                return
            }
        }
        if ($dialog.Current.NativeWindowHandle -and [DockyardQaDialog]::PostMessage($dialog.Current.NativeWindowHandle, 0x0010, 0, 0)) { return }
    }
    Start-Sleep -Milliseconds 125
}
throw 'The QA cancellation button was not found'
