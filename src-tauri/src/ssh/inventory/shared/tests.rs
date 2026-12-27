use super::super::parse;
use super::*;

fn filter() -> Filter {
    Filter {
        query: String::new(),
        port: None,
        offset: 0,
        limit: 30,
        paths: false,
    }
}

fn inventory(rows: &str) -> Inventory {
    parse(format!("DOCKYARD_INVENTORY_V1\n{rows}\nV\t\"27.5.1\"\nEND\n").as_bytes()).unwrap()
}

fn sample() -> Inventory {
    inventory(
        r#"J	1042	/private/team\Orders.jar	/srv/alpha/Orders.jar	/opt/beta	/gamma/bin/java	8080,9100
J	2001	com.shop.Main		/srv/shop	/bin/java	80,8080
J	3002	Worker		/srv/api	/bin/java	8081
D	["abc1","web-1","repo/alpine:3","RUNNING","Up (healthy)","10.20.30.40:8443->443/tcp","frontend","europe","gateway"]
D	["abc2","web-2","repo/alpine:3","exited","Exited (1)","[2001:db8::1]:8444->443/tcp","frontend","europe","gateway"]
D	["abc3","web-3","repo/alpine:3","running","Up","8445-8448->443-446/tcp","frontend","asia","gateway"]
D	["abc4","worker","repo/batch:1","exited","Up previously","9000/tcp","private","",""]
W	ss_missing
W	docker_query"#,
    )
}

#[test]
fn java_hidden_paths_are_absent_from_both_projection_and_search() {
    let data = sample();
    let mut request = Filter {
        query: "  oRdeRS   42\t8080  ".into(),
        ..filter()
    };
    assert_eq!(
        page(&data, Kind::Java, &request).unwrap(),
        json!({
            "total": 1, "offset": 0, "nextOffset": null,
            "items": [{"pid": 1042, "name": "Orders.jar", "ports": [8080, 9100]}],
            "stats": {"distinctPorts": 2},
            "warnings": [warning("ss_missing").unwrap()],
        })
    );
    for word in [
        "private",
        "team",
        "alpha",
        "beta",
        "gamma",
        "orders /srv",
        "bin/java",
        "gateway",
    ] {
        request.query = word.into();
        let result = page(&data, Kind::Java, &request).unwrap();
        assert_eq!(result["total"], 0, "{word}");
        assert_eq!(result["items"], json!([]));
        assert_eq!(result["stats"]["distinctPorts"], 0);
        assert!(result["nextOffset"].is_null());
    }
    request.query = "ORDERS alpha BETA /gamma".into();
    request.paths = true;
    let result = page(&data, Kind::Java, &request).unwrap();
    assert_eq!(result["items"], json!([data.java[0]]));
    assert!(!result.to_string().contains("Docker"));
}

#[test]
fn hidden_directories_never_reappear_as_java_names() {
    let mut data = sample();
    for (name, expected) in [
        (r"C:\Hidden\Worker.jar", "Worker.jar"),
        ("../../hidden/应用.jar", "应用.jar"),
        ("/hidden/dir/", ""),
        ("/hidden/..", ""),
        ("org.acme.App$Main", "org.acme.App$Main"),
    ] {
        data.java[0].name = name.into();
        let result = page(&data, Kind::Java, &filter()).unwrap();
        assert_eq!(result["items"][0]["name"], expected);
        let query = Filter {
            query: "HIDDEN".into(),
            ..filter()
        };
        assert_eq!(page(&data, Kind::Java, &query).unwrap()["total"], 0);
    }
}

#[test]
fn java_port_and_stats_use_all_matching_processes_before_slicing() {
    let data = sample();
    let mut request = Filter {
        port: Some(8080),
        limit: 1,
        ..filter()
    };
    let first = page(&data, Kind::Java, &request).unwrap();
    assert_eq!(first["total"], 2);
    assert_eq!(first["stats"], json!({"distinctPorts": 3}));
    assert_eq!(first["items"][0]["pid"], 1042);
    assert_eq!(first["nextOffset"], 1);
    request.offset = 1;
    let last = page(&data, Kind::Java, &request).unwrap();
    assert_eq!(last["items"][0]["pid"], 2001);
    assert_eq!(last["stats"], first["stats"]);
    assert!(last["nextOffset"].is_null());
    request.offset = 4096;
    let outside = page(&data, Kind::Java, &request).unwrap();
    assert_eq!(outside["offset"], 4096);
    assert_eq!(outside["total"], 2);
    assert_eq!(outside["items"], json!([]));
    assert!(outside["nextOffset"].is_null());
    request.offset = 0;
    request.port = Some(80);
    let exact = page(&data, Kind::Java, &request).unwrap();
    assert_eq!(exact["total"], 1);
    assert_eq!(exact["items"][0]["pid"], 2001);
    request.port = Some(808);
    assert_eq!(page(&data, Kind::Java, &request).unwrap()["total"], 0);
}

#[test]
fn docker_matches_visible_fields_and_counts_project_service_pairs() {
    let data = sample();
    let mut request = Filter {
        query: "ABC1 Web Alpine Running HEALTHY 8443 FrontEnd EuropE GateWay".into(),
        port: Some(443),
        paths: true,
        ..filter()
    };
    assert_eq!(
        page(&data, Kind::Docker, &request).unwrap(),
        json!({
            "total": 1, "offset": 0, "nextOffset": null,
            "items": [data.docker[0]],
            "stats": {"running": 1, "composeServices": 1, "dockerVersion": "27.5.1"},
            "warnings": [warning("docker_query").unwrap()],
        })
    );
    request.query = "  \t ".into();
    request.offset = 1;
    request.limit = 1;
    let result = page(&data, Kind::Docker, &request).unwrap();
    assert_eq!(result["items"], json!([data.docker[1]]));
    assert_eq!(result["total"], 3);
    assert_eq!(result["nextOffset"], 2);
    assert_eq!(
        result["stats"],
        json!({"running": 2, "composeServices": 2, "dockerVersion": "27.5.1"})
    );
    request.port = None;
    let all = page(&data, Kind::Docker, &request).unwrap();
    assert_eq!(all["total"], 4);
    assert_eq!(all["stats"], result["stats"]);
    request.query = "Orders.jar".into();
    assert_eq!(page(&data, Kind::Docker, &request).unwrap()["total"], 0);
}

#[test]
fn docker_matches_published_and_target_ports_but_never_ip_segments() {
    let ports = "10.20.30.40:18080->8080/tcp, [2001:db8:1042::7]:3000-3005->4000-4005/udp, \
                 :::9042->90/tcp, 12000-12005/sctp, 65535/tcp";
    for port in [
        18080, 8080, 3000, 3002, 3005, 4000, 4001, 4005, 9042, 90, 12000, 12004, 12005, 65535,
    ] {
        assert!(has_port(ports, port), "{port}");
    }
    for port in [
        0, 7, 10, 20, 30, 40, 80, 808, 1042, 2001, 2999, 3006, 3999, 4006, 11999, 12006,
    ] {
        assert!(!has_port(ports, port), "{port}");
    }
    assert!(has_port("127.0.0.1:8000 -> 443/TCP", 8000));
    assert!(has_port("[::]:8443->443/tcp", 443));
    assert!(has_port("::1:8181->81/tcp", 8181));
    assert!(has_port("8080->80/tcp, 9090", 80));
    assert!(has_port("1-65535/udp", 60000));
}

#[test]
fn malformed_and_bare_address_entries_do_not_invent_ports() {
    for ports in [
        "",
        "127.0.0.80",
        "[::80]",
        "2001:db8::1:80",
        "80x/tcp",
        "+80/tcp",
        "80/http",
        "80->/tcp",
        "80->90->100/tcp",
        "81-79/udp",
        "0-80",
        "80-65536",
        "80-90-100",
        "80/tcp/udp",
    ] {
        assert!(!has_port(ports, 80), "{ports}");
    }
    assert!(has_port("broken, 80/tcp", 80));
}

#[test]
fn warnings_are_scoped_and_unknown_transport_text_is_dropped() {
    let mut data = inventory(
        "W\ttools\nW\tproc_hidden\nW\tdocker_socket\nW\tjava_ports\nW\tdocker_permission\nW\tlimit",
    );
    data.warnings.push("SSH server PRIVATE fingerprint session");
    for (kind, expected, forbidden) in [
        (Kind::Java, ["proc_hidden", "java_ports"], "Docker"),
        (Kind::Docker, ["docker_socket", "docker_permission"], "Java"),
    ] {
        let result = page(&data, kind, &filter()).unwrap();
        let warnings = result["warnings"].as_array().unwrap();
        assert_eq!(warnings.len(), 4);
        assert!(warnings[0].as_str().unwrap().contains("awk"));
        assert_eq!(warnings[1], warning(expected[0]).unwrap());
        assert_eq!(warnings[2], warning(expected[1]).unwrap());
        assert_eq!(warnings[3], warning("limit").unwrap());
        assert!(!result.to_string().contains(forbidden));
        assert!(!result.to_string().contains("PRIVATE"));
    }
}

#[test]
fn serialized_byte_budget_resumes_without_gaps_for_both_kinds() {
    let path = format!("/{}", "目录\"\\".repeat(490));
    let label = "应用\"\\".repeat(690);
    let mut rows = vec!["W\tlimit".to_owned()];
    for index in 1..=41 {
        rows.push(format!("J\t{index}\tMain\t{path}\t{path}\t{path}\t443"));
        let fields = json!([
            format!("{index:012x}"),
            "web",
            label,
            "running",
            label,
            "443/tcp",
            "",
            "",
            ""
        ]);
        rows.push(format!("D\t{fields}"));
    }
    let data = inventory(&rows.join("\n"));
    for (kind, expected) in [
        (Kind::Java, json!(data.java)),
        (Kind::Docker, json!(data.docker)),
    ] {
        let mut request = Filter {
            paths: true,
            limit: 100,
            ..filter()
        };
        let mut collected = Vec::new();
        loop {
            let mut result = page(&data, kind, &request).unwrap();
            assert!(serde_json::to_vec(&result).unwrap().len() <= 200 * 1024);
            assert_eq!(result["total"], 41);
            assert_eq!(result["offset"], request.offset);
            let items = result["items"].as_array().unwrap();
            assert!(!items.is_empty());
            collected.extend_from_slice(items);
            let Some(next) = result["nextOffset"].as_u64() else {
                break;
            };
            request.offset = next as usize;
            assert_eq!(request.offset, collected.len());
            result["items"]
                .as_array_mut()
                .unwrap()
                .push(expected[request.offset].clone());
            assert!(serde_json::to_vec(&result).unwrap().len() > 200 * 1024);
        }
        assert!(request.offset > 0);
        assert_eq!(Value::Array(collected), expected);
    }
    let request = Filter {
        limit: 100,
        ..filter()
    };
    let hidden = page(&data, Kind::Java, &request).unwrap();
    assert_eq!(hidden["items"].as_array().unwrap().len(), 41);
    assert!(hidden["nextOffset"].is_null());
}

#[test]
fn exact_byte_boundary_counts_envelope_and_never_returns_a_stuck_cursor() {
    let response = |size| {
        paginate(
            std::iter::once(Value::String("x".repeat(size))),
            &filter(),
            vec!["中文告警"],
            json!({"distinctPorts": 0}),
        )
    };
    let overhead = serde_json::to_vec(&response(0).unwrap()).unwrap().len();
    let budget = 200 * 1024 - overhead;
    let exact = response(budget).unwrap();
    assert_eq!(serde_json::to_vec(&exact).unwrap().len(), 200 * 1024);
    assert!(response(budget + 1).is_err());
}
