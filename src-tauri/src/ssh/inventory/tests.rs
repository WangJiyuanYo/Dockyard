use super::*;
use serde_json::json;

const SAMPLE: &str = r#"DOCKYARD_INVENTORY_V1
J	1234	orders.jar	/srv/orders/orders.jar	/srv/orders	/opt/jdk/bin/java	8080,8443
J	5678	com.example.Main		/srv/app	/usr/bin/java	9090
V	"27.5.1"
D	["a1b2c3d4e5f6","orders-db","postgres:16","running","Up 2 hours","127.0.0.1:5432->5432/tcp","orders_default","orders","db"]
END
"#;

const NO_DOCKER: &str = "DOCKYARD_INVENTORY_V1\nW\tdocker_missing\nEND\n";

#[test]
fn ssh_inventory_fixture() {
    let inventory = parse(SAMPLE.as_bytes()).unwrap();
    assert_eq!(
        serde_json::to_value(inventory).unwrap(),
        json!({
            "java": [
                {"pid": 1234, "name": "orders.jar", "path": "/srv/orders/orders.jar",
                 "cwd": "/srv/orders", "executable": "/opt/jdk/bin/java", "ports": [8080, 8443]},
                {"pid": 5678, "name": "com.example.Main", "path": "",
                 "cwd": "/srv/app", "executable": "/usr/bin/java", "ports": [9090]}
            ],
            "docker": [
                {"id": "a1b2c3d4e5f6", "name": "orders-db", "image": "postgres:16",
                 "state": "running", "status": "Up 2 hours", "ports": "127.0.0.1:5432->5432/tcp",
                 "networks": "orders_default", "project": "orders", "service": "db"}
            ],
            "dockerVersion": "27.5.1",
            "warnings": []
        })
    );
}

#[test]
fn missing_docker_is_not_a_successful_empty_scan() {
    let inventory = parse(NO_DOCKER.as_bytes()).unwrap();
    assert!(inventory.java.is_empty());
    assert!(inventory.docker.is_empty());
    assert!(inventory.docker_version.is_empty());
    assert!(inventory
        .warnings
        .iter()
        .any(|text| text.contains("Docker")));
}

fn framed(rows: &str) -> String {
    format!("DOCKYARD_INVENTORY_V1\n{rows}\nEND\n")
}

fn inspect(rows: &str) -> Result<Inventory, String> {
    parse(framed(&format!("{rows}\nV\t\"27.1.0\"")).as_bytes())
}

#[test]
fn no_containers_or_java_is_valid_after_a_successful_probe() {
    let report = parse(framed("V\t\"26.1.5+dfsg1-2~deb12u1\"").as_bytes()).unwrap();
    assert!(report.java.is_empty());
    assert!(report.docker.is_empty());
    assert!(report.warnings.is_empty());
}

#[test]
fn preserves_spaces_unicode_literals_and_crlf() {
    let raw = framed(
        "J\t42\t订单 $(id).jar\t/应用/订单 $(id).jar\t/应用\t/opt/java (deleted)\t65535,443,1,443\nW\tdocker_socket",
    );
    let report = parse(raw.replace('\n', "\r\n").as_bytes()).unwrap();
    let service = &report.java[0];
    assert_eq!(service.path, "/应用/订单 $(id).jar");
    assert_eq!(service.executable, "/opt/java (deleted)");
    assert_eq!(service.ports, [1, 443, 65535]);
}

#[test]
fn inaccessible_fields_remain_empty_with_actionable_warnings() {
    let report = parse(
        framed("W\tproc_hidden\nW\tjava_details\nJ\t7\t\t\t\t\t\nW\tjava_ports\nW\tjava_details\nW\tdocker_permission")
            .as_bytes(),
    )
    .unwrap();
    let service = &report.java[0];
    assert_eq!(report.warnings.len(), 4);
    assert!(report.warnings[3].contains("无权"));
    assert!(service.name.is_empty() && service.path.is_empty());
    assert!(service.cwd.is_empty() && service.executable.is_empty());
    assert!(service.ports.is_empty());
}

#[test]
fn docker_preserves_exited_containers_ipv6_and_json_escapes() {
    let report = parse(
        framed(
            r#"W	docker_version
D	["12ab","db","local:5000/db:v1","exited","Exited (1) 3 days ago","","","",""]
D	["ff11","web","web:latest","running","Up 1 hour","[::]:8443-\u003e443/tcp, 8080/tcp","web,db","web-dev","app_2"]"#,
        )
        .as_bytes(),
    )
    .unwrap();
    assert_eq!(report.docker.len(), 2);
    assert_eq!(report.docker[0].state, "exited");
    assert!(report.docker[0].project.is_empty());
    assert_eq!(report.docker[1].ports, "[::]:8443->443/tcp, 8080/tcp");
    assert_eq!(report.docker[1].networks, "web,db");
    assert!(report.docker_version.is_empty());
    assert_eq!(report.warnings.len(), 1);
}

#[test]
fn each_supported_warning_is_local_and_deduplicated() {
    for code in [
        "tools",
        "proc_missing",
        "proc_hidden",
        "java_tools",
        "java_details",
        "java_target",
        "ss_missing",
        "java_ports",
        "docker_missing",
        "docker_socket",
        "docker_permission",
        "docker_version",
        "docker_query",
        "docker_format",
        "limit",
    ] {
        let report = inspect(&format!("W\t{code}\nW\t{code}")).unwrap();
        assert_eq!(report.warnings.len(), 1);
        assert!(!report.warnings[0].is_ascii());
        assert!(SCRIPT.contains(code));
    }
}

#[test]
fn rejects_unframed_truncated_or_unexpected_output_without_echoing_it() {
    for raw in [
        "",
        "DOCKYARD_INVENTORY_V1\nEND\n",
        "DOCKYARD_INVENTORY_V1\nW\tdocker_missing\n",
        "DOCKYARD_INVENTORY_V1\nW\tdocker_missing\nEND",
        "DOCKYARD_INVENTORY_V1\nW\tjava_ports\nEND\n",
        "DOCKYARD_INVENTORY_V2\nV\t\"27\"\nEND\n",
        "PRIVATE login banner\nDOCKYARD_INVENTORY_V1\nV\t\"27\"\nEND\n",
        "DOCKYARD_INVENTORY_V1\nV\t\"27\"\nEND\nPRIVATE\n",
        "DOCKYARD_INVENTORY_V1\nV\t\"27\"\nEND\nEND\n",
    ] {
        assert!(!parse(raw.as_bytes()).unwrap_err().contains("PRIVATE"));
    }
    assert!(parse(b"DOCKYARD_INVENTORY_V1\nV\t\"\xff\"\nEND\n").is_err());
}

#[test]
fn rejects_unknown_data_and_raw_errors() {
    for row in [
        "W\tdocker_query\tPRIVATE",
        "W\tdocker_PRIVATE",
        "W\tpermission denied PRIVATE",
        "error: PRIVATE",
        "E\tPRIVATE",
        "V\t\"27.0.0\"",
        "V\t\"PRIVATE\"",
        "",
    ] {
        assert!(!inspect(row).unwrap_err().contains("PRIVATE"));
    }
    for version in ["", "null", "\"\"", "\"27.1\\nPRIVATE\"", "\"v27\"", "27"] {
        let raw = framed(&format!("V\t{version}"));
        assert!(!parse(raw.as_bytes()).unwrap_err().contains("PRIVATE"));
    }
}

#[test]
fn invalid_pids_duplicate_pids_and_invalid_ports_are_rejected() {
    for pid in ["", "0", "1.0", "+8", "-1", "2147483648", "4294967296"] {
        assert!(inspect(&format!("J\t{pid}\tMain\t\t\t\t")).is_err());
    }
    for ports in ["0", "65536", "2,", "1,,2", "2 3", "+443", "-8", "tcp"] {
        assert!(inspect(&format!("J\t1\tMain\t\t\t\t{ports}")).is_err());
    }
    assert!(inspect("J\t1\tMain\t\t\t\t\nJ\t1\tOther\t\t\t\t").is_err());
}

#[test]
fn rejects_java_field_injection_and_relative_paths() {
    for row in [
        "J\t1\tMain\t\t/cwd\t/bin/java",
        "J\t1\tMain\t\t/cwd\t/bin/java\t80\tPRIVATE",
        "J\t1\tbad.jar\t./bad.jar\t\t\t",
        "J\t1\tMain\t\tcwd\t/bin/java\t",
        "J\t1\tMain\t\t\tjava\t",
        "J\t1\tMain\0PRIVATE\t\t\t\t",
        "J\t1\tMain\t\t/a\u{202e}PRIVATE\t\t",
        "J\t1\tMain\t\t\t/bin/java\rPRIVATE\t",
    ] {
        assert!(!inspect(row).unwrap_err().contains("PRIVATE"));
    }
}

#[test]
fn docker_requires_nine_strings_and_never_returns_extra_fields() {
    for payload in [
        r#"{"ID":"123","Command":"PRIVATE","Env":["PRIVATE"]}"#,
        r#"["ab","db","img","up","","","",""]"#,
        r#"["ab","db","img","up","","","","","","PRIVATE"]"#,
        r#"["ab","db","img","up","",null,"","",""]"#,
        r#"["ab","db","img","up","","","",{},""]"#,
        r#"["ab","db","img","up","\nPRIVATE","","","",""]"#,
        r#"["ab","db","img","up","ok","","","secret=PRIVATE",""]"#,
        r#"["ab","db","img","up","ok","","","",""] PRIVATE"#,
        r#"["PRIVATE","db","img","up","","","","",""]"#,
    ] {
        let error = inspect(&format!("D\t{payload}")).unwrap_err();
        assert!(!error.contains("PRIVATE"));
    }
}

#[test]
fn container_ids_are_required_and_unique() {
    let row = "D\t[\"ab\",\"db\",\"img\",\"up\",\"\",\"\",\"\",\"\",\"\"]";
    assert_eq!(inspect(&row.replace("ab", "")).unwrap_err(), INVALID);
    assert_eq!(inspect(&format!("{row}\n{row}")).unwrap_err(), INVALID);
}

#[test]
fn parser_limits_bound_memory_and_counts() {
    assert_eq!(parse(&vec![b'x'; MAX_BYTES + 1]).unwrap_err(), TOO_LARGE);
    assert_eq!(inspect(&"x".repeat(MAX_LINE + 1)).unwrap_err(), TOO_LARGE);
    assert!(inspect(&format!("J\t1\tMain\t\t/{}\t\t", "a".repeat(4096))).is_err());
    let ports = vec!["80"; MAX_PORTS + 1].join(",");
    assert_eq!(
        inspect(&format!("J\t42\tMain\t\t\t\t{ports}")).unwrap_err(),
        TOO_LARGE
    );
    let services = (1..=MAX_JAVA + 1)
        .map(|pid| format!("J\t{pid}\tMain\t\t\t\t"))
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(inspect(&services).unwrap_err(), TOO_LARGE);
    let containers = (0..=MAX_DOCKER)
        .map(|id| format!("D\t[\"{id:x}\",\"db\",\"img\",\"up\",\"\",\"\",\"\",\"\",\"\"]"))
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(inspect(&containers).unwrap_err(), TOO_LARGE);
    assert_eq!(
        inspect(&"W\tjava_ports\n".repeat(5000)).unwrap_err(),
        TOO_LARGE
    );
}

#[test]
fn script_is_suitable_for_noninteractive_sh_stdin() {
    assert!(!SCRIPT.contains('\r'));
    assert!(SCRIPT.ends_with('\n'));
    assert!(SCRIPT.contains("env -i"));
    assert!(SCRIPT.contains("docker --host \"unix://$socket\""));
    assert!(SCRIPT.contains("ps -a --format"));
    assert_eq!(SCRIPT.matches(".Label ").count(), 2);
    for unsupported in [
        ".Command",
        ".Env",
        ".Labels",
        "{{json .}}",
        "/environ",
        "sudo ",
        "eval ",
        "sh -c",
        "docker inspect",
        "ps aux",
        "ps -ef",
        "python",
    ] {
        assert!(!SCRIPT.contains(unsupported));
    }
}
