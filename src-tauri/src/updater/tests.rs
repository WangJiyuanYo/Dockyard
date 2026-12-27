use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use serde_json::json;
use std::{fs, path::Path};

fn manifest() -> Value {
    json!({
        "version":"0.11.0",
        "notes":"升级内容\n第二行",
        "pub_date":"2026-12-27T00:00:00Z",
        "platforms":{
            "windows-x86_64":{
                "signature":"a".repeat(256),
                "url":format!("{RELEASES}/download/v0.11.0/Dockyard_0.11.0_x64-setup.exe")
            },
            "windows-x86_64-portable":{
                "signature":"b".repeat(256),
                "url":format!("{RELEASES}/download/v0.11.0/Dockyard_0.11.0.exe")
            }
        }
    })
}

#[test]
fn only_a_newer_stable_release_can_be_offered() {
    for current in ["0.11.0", "0.12.0", "1.0.0"] {
        assert!(validate(&manifest(), current, false).unwrap().is_none());
    }
    for portable in [false, true] {
        let release = validate(&manifest(), "0.9.9", portable).unwrap().unwrap();
        assert_eq!(release.version, "0.11.0");
        assert_eq!(release.notes, "升级内容\n第二行");
        assert_eq!(release.date.unwrap(), "2026-12-27T00:00:00Z");
    }
    for version in ["0.12.0-beta.2", "1.0.0+build", "../1", "v1.2.3", "0.12"] {
        let mut raw = manifest();
        raw["version"] = json!(version);
        assert!(validate(&raw, "0.10.0", false).is_err());
    }
}

#[test]
fn no_external_download_urls_or_swapped_installers() {
    for portable in [true, false] {
        for address in [
            "file:///C:/temp/file.exe",
            "https://github.com/other/repo/releases/download/v0.11.0/file.exe",
            "http://localhost/example",
            manifest()["platforms"][target(!portable)]["url"]
                .as_str()
                .unwrap(),
        ] {
            let mut raw = manifest();
            raw["platforms"][target(portable)]["url"] = json!(address);
            assert!(validate(&raw, "0.10.0", portable).is_err());
        }
        let mut raw = manifest();
        raw["platforms"][target(portable)]["signature"] = json!("");
        assert!(validate(&raw, "0.10.0", portable).is_err());
    }
}

fn decode(value: &str) -> String {
    String::from_utf8(STANDARD.decode(value.trim()).unwrap()).unwrap()
}

fn public_key(portable: bool) -> PublicKey {
    let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    let updater = &config["plugins"]["updater"];
    assert_eq!(updater["requireSignedVersion"], true);
    assert_eq!(
        updater["endpoints"][0],
        format!("{RELEASES}/latest/download/latest.json")
    );
    let key = if portable {
        PORTABLE_KEY
    } else {
        updater["pubkey"].as_str().unwrap()
    };
    PublicKey::decode(&decode(key)).unwrap()
}

#[test]
fn release_config_and_public_keys() {
    for portable in [true, false] {
        public_key(portable);
    }
    let runner = crate::runner::Runner::default();
    let guard = runner.idle_for_update().unwrap();
    assert!(runner.idle_for_update().is_err());
    drop(guard);
    assert!(runner.idle_for_update().is_ok());
}

#[test]
#[ignore = "run with DOCKYARD_SIGNED_OUTPUT after signing release artifacts"]
fn signed_artifacts() {
    let directory = std::env::var_os("DOCKYARD_SIGNED_OUTPUT").unwrap();
    let directory = Path::new(&directory);
    let raw: Value =
        serde_json::from_slice(&fs::read(directory.join("latest.json")).unwrap()).unwrap();
    for portable in [true, false] {
        let release = validate(&raw, "0.0.0", portable).unwrap().unwrap();
        assert_eq!(release.version, env!("CARGO_PKG_VERSION"));
        let entry = &raw["platforms"][target(portable)];
        let file = entry["url"].as_str().unwrap().rsplit('/').next().unwrap();
        let encoded = entry["signature"].as_str().unwrap();
        assert_eq!(
            encoded,
            fs::read_to_string(directory.join(format!("{file}.sig")))
                .unwrap()
                .trim()
        );
        let signature = Signature::decode(&decode(encoded)).unwrap();
        let mut bytes = fs::read(directory.join(file)).unwrap();
        assert!(bytes.starts_with(b"MZ") && bytes.len() <= transfer::PACKAGE_LIMIT);
        let key = public_key(portable);
        key.verify(&bytes, &signature, false).unwrap();
        assert!(signature
            .trusted_comment()
            .ends_with(&format!("\tversion:{}", release.version)));
        assert!(public_key(!portable)
            .verify(&bytes, &signature, false)
            .is_err());
        bytes[0] ^= 1;
        assert!(key.verify(&bytes, &signature, false).is_err());
    }
}
