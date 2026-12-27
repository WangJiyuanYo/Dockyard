use serde::{Deserialize, Serialize};
use std::io;
use std::mem::offset_of;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR},
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCP6TABLE_OWNER_PID,
        MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, MIB_TCP_STATE_LISTEN, MIB_UDP6ROW_OWNER_PID,
        MIB_UDP6TABLE_OWNER_PID, MIB_UDPROW_OWNER_PID, MIB_UDPTABLE_OWNER_PID,
        TCP_TABLE_OWNER_PID_LISTENER, UDP_TABLE_OWNER_PID,
    },
    Networking::WinSock::{AF_INET, AF_INET6},
};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub(super) enum Protocol {
    Tcp,
    Udp,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Binding {
    pub protocol: Protocol,
    pub socket: SocketAddr,
    pub pid: u32,
}

fn ipv4(address: u32, port: u32) -> SocketAddr {
    let ip = Ipv4Addr::from(address.to_ne_bytes());
    SocketAddr::from((ip, u16::from_be(port as u16)))
}

fn ipv6(address: [u8; 16], scope: u32, port: u32) -> SocketAddr {
    SocketAddr::V6(SocketAddrV6::new(
        Ipv6Addr::from(address),
        u16::from_be(port as u16),
        0,
        u32::from_be(scope),
    ))
}

fn read_table(protocol: Protocol, family: u16) -> Result<Vec<u32>, String> {
    let version = if family == AF_INET { "IPv4" } else { "IPv6" };
    let mut bytes = 4096u32;
    for _ in 0..6 {
        if bytes > 64 * 1024 * 1024 {
            break;
        }
        let mut buffer = vec![0u32; bytes.div_ceil(4) as usize];
        let pointer = buffer.as_mut_ptr().cast();
        let status = unsafe {
            match protocol {
                Protocol::Tcp => GetExtendedTcpTable(
                    pointer,
                    &mut bytes,
                    0,
                    family.into(),
                    TCP_TABLE_OWNER_PID_LISTENER,
                    0,
                ),
                Protocol::Udp => GetExtendedUdpTable(
                    pointer,
                    &mut bytes,
                    0,
                    family.into(),
                    UDP_TABLE_OWNER_PID,
                    0,
                ),
            }
        };
        match status {
            NO_ERROR => {
                buffer.truncate(bytes as usize / 4);
                return Ok(buffer);
            }
            ERROR_INSUFFICIENT_BUFFER => continue,
            code => {
                let error = io::Error::from_raw_os_error(code as i32);
                return Err(format!("读取 {version} {protocol:?} 端口表失败 · {error}"));
            }
        }
    }
    Err(format!(
        "{version} {protocol:?} 端口表过大或变化频繁，请刷新重试"
    ))
}

macro_rules! rows {
    ($buffer:ident, $table:ty, $row:ty) => {{
        let count = *$buffer.first().ok_or("端口表缺少记录数")? as usize;
        let data = $buffer
            .get(offset_of!($table, table) / 4..)
            .ok_or("端口表头不完整")?;
        let (prefix, records, _) = unsafe { data.align_to::<$row>() };
        if !prefix.is_empty() {
            return Err("端口表未正确对齐".into());
        }
        records.get(..count).ok_or("端口表记录不完整")?
    }};
}

pub(super) fn tcp_listeners() -> Result<Vec<Binding>, String> {
    let mut bindings = Vec::new();
    let protocol = Protocol::Tcp;
    let v4 = read_table(protocol, AF_INET)?;
    for row in rows!(v4, MIB_TCPTABLE_OWNER_PID, MIB_TCPROW_OWNER_PID) {
        if row.dwState == MIB_TCP_STATE_LISTEN as u32 {
            bindings.push(Binding {
                protocol,
                socket: ipv4(row.dwLocalAddr, row.dwLocalPort),
                pid: row.dwOwningPid,
            });
        }
    }
    let v6 = read_table(protocol, AF_INET6)?;
    for row in rows!(v6, MIB_TCP6TABLE_OWNER_PID, MIB_TCP6ROW_OWNER_PID) {
        if row.dwState == MIB_TCP_STATE_LISTEN as u32 {
            bindings.push(Binding {
                protocol,
                socket: ipv6(row.ucLocalAddr, row.dwLocalScopeId, row.dwLocalPort),
                pid: row.dwOwningPid,
            });
        }
    }
    Ok(bindings)
}

pub(super) fn all_bindings() -> Result<Vec<Binding>, String> {
    let mut bindings = tcp_listeners()?;
    let protocol = Protocol::Udp;
    let v4 = read_table(protocol, AF_INET)?;
    for row in rows!(v4, MIB_UDPTABLE_OWNER_PID, MIB_UDPROW_OWNER_PID) {
        bindings.push(Binding {
            protocol,
            socket: ipv4(row.dwLocalAddr, row.dwLocalPort),
            pid: row.dwOwningPid,
        });
    }
    let v6 = read_table(protocol, AF_INET6)?;
    for row in rows!(v6, MIB_UDP6TABLE_OWNER_PID, MIB_UDP6ROW_OWNER_PID) {
        bindings.push(Binding {
            protocol,
            socket: ipv6(row.ucLocalAddr, row.dwLocalScopeId, row.dwLocalPort),
            pid: row.dwOwningPid,
        });
    }
    bindings.sort_unstable_by_key(|row| (row.socket.port(), row.protocol, row.socket, row.pid));
    bindings.dedup();
    Ok(bindings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ports_addresses_and_scopes_use_network_byte_order() {
        let packed = u32::from_ne_bytes([127, 2, 3, 4]);
        let port = u32::from(8080u16.to_be()) | 0xabcd_0000;
        assert_eq!(ipv4(packed, port).to_string(), "127.2.3.4:8080");
        let ip = "fe80::1".parse::<Ipv6Addr>().unwrap();
        assert_eq!(
            ipv6(ip.octets(), 42u32.to_be(), port).to_string(),
            "[fe80::1%42]:8080"
        );
    }

    #[test]
    fn incomplete_or_oversized_record_counts_are_rejected() {
        fn count(buffer: &[u32]) -> Result<usize, String> {
            Ok(rows!(buffer, MIB_TCPTABLE_OWNER_PID, MIB_TCPROW_OWNER_PID).len())
        }
        assert_eq!(count(&[0]), Ok(0));
        assert!(count(&[]).is_err());
        assert!(count(&[1, 0]).is_err());
        assert!(count(&[u32::MAX]).is_err());
    }
}
