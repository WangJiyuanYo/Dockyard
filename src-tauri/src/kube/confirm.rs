use super::{files::Files, Context, Outcome};
use std::{sync::Arc, time::Duration};
use tauri::WebviewWindow;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::{oneshot, Mutex};

pub(super) struct Prompt {
    pub title: &'static str,
    pub button: &'static str,
    pub message: String,
}

impl Prompt {
    pub fn trust(files: &Files, automatic: bool) -> Self {
        let policy = if automatic {
            "自动匹配已开启。将查询所选集群版本，按需从 dl.k8s.io 下载、校验和运行同次版本 kubectl。旧版客户端可能已停止安全更新。"
        } else {
            "手动模式只使用所选客户端。将查询集群版本以检查兼容性。"
        };
        Self {
            title: "Dockyard · 信任 Kubernetes 连接",
            button: "信任并连接",
            message: format!(
                "仅在信任以下两个本机文件时继续。\n\nkubectl 程序\n{}\n\nkubeconfig 配置\n{}\n\n\
                 Dockyard 将运行此程序。配置可能执行本机认证插件并向集群发送凭据。\
                 本次连接不加载 kuberc 偏好文件及其中的插件策略。\n\n{policy}",
                files.executable.display(),
                files.config.display()
            ),
        }
    }

    pub fn change(
        context: &Context,
        namespace: &str,
        button: &'static str,
        args: &[String],
    ) -> Self {
        Self {
            title: "Dockyard · 确认 Kubernetes 变更",
            button,
            message: format!(
                "此操作会修改集群，可能中断正在运行的服务。\n\n集群　{}\n上下文　{}\n命名空间　{}\n\n\
                 将执行的命令\nkubectl {}\n\n确认在该命名空间执行变更？",
                context.cluster,
                context.name,
                namespace,
                args.join(" ")
            ),
        }
    }

    pub async fn show(self, window: &WebviewWindow, dialog: &Arc<Mutex<()>>) -> Outcome<()> {
        let guard = dialog
            .clone()
            .try_lock_owned()
            .map_err(|_| "请先处理当前 Kubernetes 确认窗口")?;
        let (send, answer) = oneshot::channel();
        window
            .dialog()
            .message(self.message)
            .parent(window)
            .title(self.title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                self.button.into(),
                "取消".into(),
            ))
            .show(move |approved| {
                drop(guard);
                let _ = send.send(approved);
            });
        match tokio::time::timeout(Duration::from_secs(120), answer).await {
            Ok(Ok(true)) => Ok(()),
            Ok(Ok(false)) => Err("已取消 Kubernetes 操作".into()),
            _ => Err("未收到有效的 Kubernetes 操作确认".into()),
        }
    }
}
