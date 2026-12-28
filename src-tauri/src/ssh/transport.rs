use super::{credentials, inventory, trust, Auth, Outcome, Reply, Request, Ssh, IDLE, OFFLINE};
use russh::{
    client,
    keys::{Algorithm, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate},
    ChannelMsg, Disconnect,
};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri::WebviewWindow;
use tokio::{
    sync::{mpsc, oneshot},
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

const ATTEMPT: Duration = Duration::from_secs(15);
const HANDSHAKE: &str = "无法建立 SSH 连接，请检查地址、端口、网络及服务器支持的主机密钥类型";
const AUTH_FAILED: &str = "SSH 认证失败，请检查用户名、登录凭据及服务端允许的认证方式";
const CHANNEL_FAILED: &str = "无法执行只读检查，请确认服务器允许 SSH exec 并提供 sh";
const LIMIT: usize = 2 * 1024 * 1024;
type Challenge = (String, oneshot::Sender<bool>);
type Client = client::Handle<Verifier>;

pub(super) struct Verifier(Option<oneshot::Sender<Challenge>>);

impl client::Handler for Verifier {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let Some(challenge) = self.0.take() else {
            return Ok(false);
        };
        if key.certificate().is_some() {
            return Ok(false);
        }
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let (answer, result) = oneshot::channel();
        Ok(challenge.send((fingerprint, answer)).is_ok() && result.await.unwrap_or(false))
    }
}

pub(super) async fn connect(
    window: &WebviewWindow,
    ssh: &Ssh,
    directory: PathBuf,
    label: String,
    request: &mut Request,
) -> Outcome<(Client, String, Option<credentials::Sealed>)> {
    let mut config = client::Config::default();
    config.inactivity_timeout = Some(IDLE);
    config.keepalive_interval = Some(Duration::from_secs(45));
    config.keepalive_max = 2;
    config.max_channels = 4;
    let (send, challenge) = oneshot::channel();
    let handshake = client::connect(
        Arc::new(config),
        (request.host.clone(), request.port),
        Verifier(Some(send)),
    );
    tokio::pin!(handshake);
    let (fingerprint, permit) = tokio::select! {
        _ = &mut handshake => return Err(HANDSHAKE.into()),
        value = challenge => value.map_err(|_| HANDSHAKE)?,
        _ = sleep(ATTEMPT) => return Err("SSH 连接超时，请检查主机和端口".into()),
    };
    let (mut client, sealed) = {
        let _trust = ssh.trust.lock().await;
        let mut pins = trust::Pins::load(directory.clone())?;
        let known = pins.known(&label, &fingerprint)?;
        let sealed = credentials::prepare(&directory, request, &fingerprint, known)?;
        trust::authorize(window, &ssh.dialog, request, &label, &fingerprint, known).await?;
        permit.send(true).map_err(|_| HANDSHAKE)?;
        let client = timeout(ATTEMPT, &mut handshake)
            .await
            .map_err(|_| "SSH 握手超时，请重新连接")?
            .map_err(|_| HANDSHAKE)?;
        pins.remember(label, fingerprint.clone())?;
        (client, sealed)
    };
    timeout(Duration::from_secs(30), authenticate(&mut client, request))
        .await
        .map_err(|_| "SSH 认证超时，请重新连接")??;
    Ok((client, fingerprint, sealed))
}

async fn authenticate(client: &mut Client, request: &mut Request) -> Outcome<()> {
    let secret = std::mem::take(&mut request.secret);
    let user = request.user.as_str();
    let result = match request.auth {
        Auth::Password => client.authenticate_password(user, secret).await,
        Auth::Key | Auth::Inline => {
            let path = std::mem::take(&mut request.key_path);
            let content = (request.auth == Auth::Inline)
                .then(|| Zeroizing::new(std::mem::take(&mut request.key_content)));
            let passphrase = Zeroizing::new(secret);
            let key = tokio::task::spawn_blocking(move || match content {
                Some(text) => trust::decode_key(text, passphrase),
                None => trust::read_key(&path, passphrase),
            })
            .await
            .map_err(|_| "无法读取 SSH 私钥")??;
            let hash = if matches!(key.algorithm(), Algorithm::Rsa { .. }) {
                match client
                    .best_supported_rsa_hash()
                    .await
                    .map_err(|_| AUTH_FAILED)?
                {
                    Some(None) => return Err("服务器不支持 RSA SHA-2 登录，请使用其他密钥".into()),
                    Some(hash) => hash,
                    None => Some(HashAlg::Sha256),
                }
            } else {
                None
            };
            client
                .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
                .await
        }
    };
    if result.map_err(|_| AUTH_FAILED)?.success() {
        Ok(())
    } else {
        Err(AUTH_FAILED.into())
    }
}

async fn collect(client: &Client) -> Outcome<inventory::Inventory> {
    let mut channel = client
        .channel_open_session()
        .await
        .map_err(|_| CHANNEL_FAILED)?;
    let result = async {
        channel
            .exec(true, "sh -s")
            .await
            .map_err(|_| CHANNEL_FAILED)?;
        let mut output = Vec::new();
        let mut bytes = 0;
        let mut exit = None;
        let mut sent = false;
        while let Some(message) = channel.wait().await {
            match message {
                ChannelMsg::Success if !sent => {
                    sent = true;
                    let script = inventory::SCRIPT.replace("\r\n", "\n");
                    channel
                        .data_bytes(script)
                        .await
                        .map_err(|_| CHANNEL_FAILED)?;
                    channel.eof().await.map_err(|_| CHANNEL_FAILED)?;
                }
                ChannelMsg::Data { data } => {
                    bytes += data.len();
                    if bytes <= LIMIT {
                        output.extend_from_slice(&data);
                    }
                }
                ChannelMsg::ExtendedData { data, .. } => bytes += data.len(),
                ChannelMsg::ExitStatus { exit_status } => exit = Some(exit_status),
                ChannelMsg::Close => break,
                ChannelMsg::Failure | ChannelMsg::ExitSignal { .. } => {
                    return Err(CHANNEL_FAILED.into())
                }
                _ => {}
            }
            if bytes > LIMIT {
                return Err("远端输出已超过 2 MiB，已停止本次检查".into());
            }
        }
        if !sent || exit != Some(0) {
            return Err("远端检查未正常结束，请确认目标为 Linux 且允许只读检查".into());
        }
        inventory::parse(&output)
    }
    .await;
    let _ = channel.close().await;
    result
}

pub(super) async fn serve(
    mut client: Client,
    mut commands: mpsc::Receiver<Reply>,
    stop: CancellationToken,
) {
    loop {
        let mut reply = tokio::select! {
            biased;
            _ = stop.cancelled() => break,
            _ = &mut client => return,
            _ = sleep(IDLE) => break,
            Some(reply) = commands.recv() => reply,
        };
        let result = tokio::select! {
            biased;
            _ = stop.cancelled() => {
                let _ = reply.send(Err(OFFLINE.into()));
                break;
            }
            _ = reply.closed() => continue,
            value = timeout(Duration::from_secs(25), collect(&client)) => value,
        };
        match result {
            Ok(value) => {
                let _ = reply.send(value);
            }
            Err(_) => {
                let _ = reply.send(Err("SSH 只读检查超时，连接已关闭".into()));
                break;
            }
        }
    }
    stop.cancel();
    let _ = timeout(
        Duration::from_secs(1),
        client.disconnect(Disconnect::ByApplication, "", ""),
    )
    .await;
}
