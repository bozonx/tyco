//! What kind of destination an IP address is: the internet, this computer,
//! the local network, or a range nothing may reach. Shared by the chat image
//! downloads (public only) and the `http_request` tool (by its network
//! access).

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::errors::AppError;

/// The class of a destination address.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum AddressClass {
    /// Everything not listed below.
    Public,
    /// This computer: `127.0.0.0/8`, `::1`.
    Loopback,
    /// The local network: `10/8`, `172.16/12`, `192.168/16`, CGNAT
    /// `100.64/10`, ULA `fc00::/7`.
    Private,
    /// Link-local (cloud metadata among them), unspecified, multicast,
    /// broadcast, reserved and documentation ranges: never reached.
    Blocked,
}

fn classify_v4(address: Ipv4Addr) -> AddressClass {
    let [a, b, c, _] = address.octets();
    if a == 127 {
        return AddressClass::Loopback;
    }
    if a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168) {
        return AddressClass::Private;
    }
    if a == 100 && (64..=127).contains(&b) {
        return AddressClass::Private;
    }
    let is_blocked = a == 0
        || a >= 224
        || (a == 169 && b == 254)
        // IETF protocol assignments, TEST-NET-1/2/3, benchmarking, 6to4 relay
        || (a == 192 && b == 0 && (c == 0 || c == 2))
        || (a == 192 && b == 88 && c == 99)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113);
    if is_blocked {
        AddressClass::Blocked
    } else {
        AddressClass::Public
    }
}

/// The IPv4 address an IPv6 one stands for: mapped, NAT64, 6to4, Teredo.
fn embedded_v4(address: Ipv6Addr) -> Option<Ipv4Addr> {
    if let Some(mapped) = address.to_ipv4_mapped() {
        return Some(mapped);
    }
    let s = address.segments();
    let v4 = |high: u16, low: u16| Ipv4Addr::from(((high as u32) << 16) | low as u32);
    match s {
        // NAT64 well-known prefix 64:ff9b::/96
        [0x64, 0xff9b, 0, 0, 0, 0, high, low] => Some(v4(high, low)),
        // 6to4 2002:AABB:CCDD::/48
        [0x2002, high, low, ..] => Some(v4(high, low)),
        // Teredo 2001:0::/32: the client address, inverted, in the last 32 bits
        [0x2001, 0, _, _, _, _, high, low] => Some(v4(!high, !low)),
        _ => None,
    }
}

fn classify_v6(address: Ipv6Addr) -> AddressClass {
    if let Some(v4) = embedded_v4(address) {
        return classify_v4(v4);
    }
    if address == Ipv6Addr::LOCALHOST {
        return AddressClass::Loopback;
    }
    let first = address.segments()[0];
    if (first & 0xfe00) == 0xfc00 {
        return AddressClass::Private;
    }
    let second = address.segments()[1];
    // global unicast only; documentation 2001:db8::/32 and the other
    // special ranges of 2001::/23 are not destinations
    let is_global =
        (first & 0xe000) == 0x2000 && !(first == 0x2001 && (second == 0xdb8 || second < 0x200));
    if is_global {
        AddressClass::Public
    } else {
        AddressClass::Blocked
    }
}

/// The class of one address.
pub fn classify(address: IpAddr) -> AddressClass {
    match address {
        IpAddr::V4(address) => classify_v4(address),
        IpAddr::V6(address) => classify_v6(address),
    }
}

/// The class all the addresses share; `None` for none or a mix, which a
/// rebinding answer could use to switch destinations between checks.
pub fn shared_class(addresses: &[SocketAddr]) -> Option<AddressClass> {
    let first = classify(addresses.first()?.ip());
    addresses
        .iter()
        .all(|address| classify(address.ip()) == first)
        .then_some(first)
}

/// The class a URL host has without resolving it: an IP literal's own,
/// `localhost` (and its subdomains) this computer, any other name the
/// internet. The approvals of the webview key by it; Rust checks it against
/// the resolution.
pub fn assumed_class_of_host(host: &url::Host<&str>) -> AddressClass {
    match host {
        url::Host::Ipv4(address) => classify_v4(*address),
        url::Host::Ipv6(address) => classify_v6(*address),
        url::Host::Domain(name) => {
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            if name == "localhost" || name.ends_with(".localhost") {
                AddressClass::Loopback
            } else {
                AddressClass::Public
            }
        }
    }
}

/// Whether a host name is one a single device knows the meaning of: an IP
/// literal of this computer or the local network, `localhost`, or a name
/// without a dot that only a local resolver answers.
pub fn is_device_local_host(host: &url::Host<&str>) -> bool {
    match host {
        url::Host::Domain(name) => {
            let name = name.trim_end_matches('.');
            !name.contains('.') || assumed_class_of_host(host) == AddressClass::Loopback
        }
        _ => matches!(
            assumed_class_of_host(host),
            AddressClass::Loopback | AddressClass::Private
        ),
    }
}

/// Resolves `host` within `timeout`; the addresses, never empty.
pub async fn resolve(
    host: &str,
    port: u16,
    timeout: Duration,
) -> Result<Vec<SocketAddr>, AppError> {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let addresses = tokio::time::timeout(timeout, tokio::net::lookup_host((host, port)))
        .await
        .map_err(|_| AppError::Failed("Host resolution timed out".into()))?
        .map_err(|_| AppError::Failed("Could not resolve the host".into()))?
        .collect::<Vec<_>>();
    if addresses.is_empty() {
        return Err(AppError::Failed("The host has no addresses".into()));
    }
    Ok(addresses)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn class(ip: &str) -> AddressClass {
        classify(ip.parse().unwrap())
    }

    #[test]
    fn classifies_the_ranges() {
        for ip in ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"] {
            assert_eq!(class(ip), AddressClass::Loopback, "{ip}");
        }
        for ip in [
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.10",
            "100.64.0.1",
            "fc00::1",
            "fd12:3456::1",
            "::ffff:192.168.0.1",
        ] {
            assert_eq!(class(ip), AddressClass::Private, "{ip}");
        }
        for ip in [
            "0.0.0.0",
            "169.254.169.254",
            "224.0.0.1",
            "255.255.255.255",
            "192.0.2.1",
            "198.18.0.1",
            "203.0.113.1",
            "fe80::1",
            "::",
            "ff02::1",
            "2001:db8::1",
        ] {
            assert_eq!(class(ip), AddressClass::Blocked, "{ip}");
        }
        for ip in ["8.8.8.8", "172.32.0.1", "2606:4700::1111"] {
            assert_eq!(class(ip), AddressClass::Public, "{ip}");
        }
    }

    #[test]
    fn classifies_embedded_ipv4_as_that_address() {
        // NAT64
        assert_eq!(class("64:ff9b::7f00:1"), AddressClass::Loopback);
        assert_eq!(class("64:ff9b::a9fe:a9fe"), AddressClass::Blocked);
        assert_eq!(class("64:ff9b::808:808"), AddressClass::Public);
        // 6to4
        assert_eq!(class("2002:7f00:1::"), AddressClass::Loopback);
        assert_eq!(class("2002:c0a8:101::1"), AddressClass::Private);
        // Teredo: 127.0.0.1 inverted is 80ff:fffe
        assert_eq!(
            class("2001:0:4136:e378:8000:63bf:80ff:fffe"),
            AddressClass::Loopback
        );
    }

    #[test]
    fn a_mix_of_classes_has_no_shared_class() {
        let public: SocketAddr = "8.8.8.8:443".parse().unwrap();
        let private: SocketAddr = "10.0.0.1:443".parse().unwrap();
        assert_eq!(shared_class(&[public, public]), Some(AddressClass::Public));
        assert_eq!(shared_class(&[public, private]), None);
        assert_eq!(shared_class(&[]), None);
    }

    #[test]
    fn assumes_the_class_of_a_host() {
        let host = |value: &str| url::Url::parse(value).unwrap();
        let assumed = |value: &str| assumed_class_of_host(&host(value).host().unwrap());
        assert_eq!(assumed("http://localhost:8080/"), AddressClass::Loopback);
        assert_eq!(assumed("http://api.localhost/"), AddressClass::Loopback);
        assert_eq!(assumed("http://192.168.1.10/"), AddressClass::Private);
        assert_eq!(assumed("http://[::1]/"), AddressClass::Loopback);
        assert_eq!(assumed("https://example.com/"), AddressClass::Public);
        let local = |value: &str| is_device_local_host(&host(value).host().unwrap());
        assert!(local("http://nas/"));
        assert!(local("http://10.0.0.2/"));
        assert!(local("http://localhost/"));
        assert!(!local("https://example.com/"));
        assert!(!local("https://8.8.8.8/"));
    }
}
