//! The webview gets a single read-only command, not a general HTTP client.
use ipnet::IpNet;
use reqwest::{redirect::Policy, Client, Url};
use serde::Serialize;
use std::{
    net::{IpAddr, SocketAddr},
    sync::LazyLock,
    time::Duration,
};
use tokio::{net::lookup_host, time::timeout};

const MAX_BYTES: usize = 2_000_000;
const DEADLINE: Duration = Duration::from_secs(9);
const DEFAULT_PORTS: &str = "3001,3002";

// Keep these in sync with feed-fetch.ts: no LAN, special use, translation,
// documentation or cloud metadata addresses. IPv6 is global unicast only.
static RESERVED: LazyLock<Vec<IpNet>> = LazyLock::new(|| {
    [
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",
        "127.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.0.0.0/24",
        "192.0.2.0/24",
        "192.88.99.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/3",
        "168.63.129.16/32",
        "2001::/23",
        "2001:db8::/32",
        "2002::/16",
        "3fff::/20",
    ]
    .iter()
    .map(|s| s.parse().unwrap())
    .collect()
});

fn public(ip: IpAddr) -> bool {
    if let IpAddr::V6(v6) = ip {
        if v6.segments()[0] & 0xe000 != 0x2000 {
            return false;
        }
    }
    !RESERVED.iter().any(|net| net.contains(&ip))
}

fn preview_file(path: &str) -> bool {
    if let Some(name) = path.strip_prefix("/.well-known/") {
        return matches!(name, "sideband.json" | "head.json" | "events.json");
    }
    matches!(
        path.strip_prefix("/public/")
            .unwrap_or_else(|| path.strip_prefix('/').unwrap_or(path)),
        "sideband/feed.json"
            | "sideband/head.json"
            | "sideband/events.json"
            | "rss.xml"
            | "atom.xml"
            | "feed.xml"
    )
}

fn preview_ports(value: &str) -> Result<Vec<u16>, Reply> {
    value
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.parse::<u16>()
                .ok()
                .filter(|n| *n >= 1024 && s.bytes().all(|c| c.is_ascii_digit()))
                .ok_or_else(|| {
                    reply(
                        403,
                        "SIDEBAND_PREVIEW_PORTS must list ports between 1024 and 65535.",
                    )
                })
        })
        .collect()
}

#[derive(Debug, Serialize)]
pub struct Reply {
    status: u16,
    body: String,
}

fn reply(status: u16, body: impl Into<String>) -> Reply {
    Reply {
        status,
        body: body.into(),
    }
}

fn unavailable(_: impl std::fmt::Display) -> Reply {
    reply(
        502,
        "Cannot reach the feed. Check the URL and the feed server.",
    )
}

fn checked_addresses(addrs: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, Reply> {
    if addrs.is_empty() || addrs.iter().any(|addr| !public(addr.ip())) {
        return Err(reply(403, "Feed must resolve to a public address."));
    }
    Ok(addrs)
}

async fn destination(url: &Url, ports: &str) -> Result<Vec<SocketAddr>, Reply> {
    let host = url
        .host_str()
        .ok_or_else(|| reply(400, "Invalid feed URL."))?;
    if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err(reply(400, "Invalid feed URL."));
    }
    if matches!(host, "localhost" | "127.0.0.1") {
        let port = url.port().unwrap_or_default();
        if url.scheme() != "http" || !preview_ports(ports)?.contains(&port) {
            return Err(reply(
                403,
                "Use HTTP on a port allowed by SIDEBAND_PREVIEW_PORTS.",
            ));
        }
        if url.query().is_some() || !preview_file(url.path()) {
            // A missing homepage must not stop discovery at conventional paths.
            return Err(reply(404, "Local preview only serves public Sideband files and rss.xml, atom.xml or feed.xml."));
        }
        return Ok(vec![SocketAddr::from(([127, 0, 0, 1], port))]);
    }
    if url.scheme() != "https" || url.port().is_some() {
        return Err(reply(403, "Use a public HTTPS feed on port 443."));
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        return checked_addresses(vec![SocketAddr::new(ip, 443)]);
    }
    if !host.contains('.') {
        return Err(reply(403, "Enter a public domain name."));
    }
    let addrs = lookup_host((host, 443))
        .await
        .map_err(unavailable)?
        .collect();
    checked_addresses(addrs)
}

async fn download(raw: &str, ports: &str) -> Result<String, Reply> {
    if raw.len() > 8192 {
        return Err(reply(400, "Feed URL too long."));
    }
    let url = Url::parse(raw).map_err(|_| reply(400, "Invalid feed URL."))?;
    let addrs = destination(&url, ports).await?;
    // Pin the checked DNS results for this request. Keep the hostname in the
    // URL so Host, SNI and certificate verification all use the original name.
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .resolve_to_addrs(url.host_str().unwrap(), &addrs)
        .build()
        .map_err(unavailable)?;
    let mut res = client.get(url).send().await.map_err(unavailable)?;
    if res.status().is_redirection() {
        return Err(reply(422, "Feed redirected. Enter its final URL instead."));
    }
    if !res.status().is_success() {
        return Err(reply(
            404,
            format!("Station unavailable (HTTP {}).", res.status().as_u16()),
        ));
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(unavailable)? {
        if chunk.len() > MAX_BYTES - body.len() {
            return Err(reply(413, "Feed response exceeds 2 MB."));
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| reply(422, "Feed is not valid UTF-8."))
}

#[tauri::command]
pub async fn fetch_feed(url: String) -> Reply {
    let ports = std::env::var("SIDEBAND_PREVIEW_PORTS").unwrap_or_else(|_| DEFAULT_PORTS.into());
    match timeout(DEADLINE, download(&url, &ports)).await {
        Ok(Ok(body)) => reply(200, body),
        Ok(Err(failure)) => failure,
        Err(_) => reply(504, "Feed request timed out."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    #[test]
    fn rejects_private_special_and_mixed_dns_answers() {
        let global = "1.1.1.1:443".parse().unwrap();
        assert!(
            checked_addresses(vec![global, "[2606:4700:4700::1111]:443".parse().unwrap()]).is_ok()
        );
        assert!(checked_addresses(vec![]).is_err());
        for ip in [
            "127.1.1.1",
            "192.168.5.4",
            "169.254.169.254",
            "10.20.1.5",
            "168.63.129.16",
            "::1",
            "::ffff:7f00:1",
            "fc00::1",
            "2001:db8::1",
            "2002:7f00:1::",
        ] {
            let addr = SocketAddr::new(ip.parse().unwrap(), 443);
            assert_eq!(
                checked_addresses(vec![global, addr]).unwrap_err().status,
                403
            );
        }
    }

    #[tokio::test]
    async fn preview_is_scoped_to_ports_and_public_files() {
        for path in [
            "/rss.xml",
            "/public/atom.xml",
            "/sideband/events.json",
            "/public/sideband/feed.json",
            "/.well-known/sideband.json",
        ] {
            let url = Url::parse(&format!("http://localhost:3002{path}")).unwrap();
            assert_eq!(
                destination(&url, DEFAULT_PORTS).await.unwrap(),
                vec![SocketAddr::from(([127, 0, 0, 1], 3002))]
            );
            assert!(destination(&url, "").await.is_err());
        }
        for url in [
            "file:///etc/hosts",
            "http://example.org/rss.xml",
            "https://example.org:8080/",
            "https://[::1]/",
            "https://10.1.2.3/",
            "https://user:pass@example.org/",
            "http://localhost:3003/rss.xml",
            "http://127.0.0.1:3001/.sideband/secret",
            "http://localhost:3001//rss.xml",
            "http://localhost:3002/rss.xml?debug",
            "http://localhost:3002/rss.xml#test",
        ] {
            assert!(
                destination(&Url::parse(url).unwrap(), DEFAULT_PORTS)
                    .await
                    .is_err(),
                "{url}"
            );
        }
        assert!(preview_ports("3001,22").is_err());
        assert!(preview_ports("65536").is_err());
    }

    async fn serve_once(status: &str, body: &[u8]) -> Result<String, Reply> {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let headers = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let data = body.to_vec();
        std::thread::spawn(move || {
            let (mut client, _) = server.accept().unwrap();
            let mut req = [0; 1024];
            let n = client.read(&mut req).unwrap();
            let request = String::from_utf8_lossy(&req[..n]).to_ascii_lowercase();
            assert!(request.starts_with("get /rss.xml "));
            assert!(!request.contains("cookie:") && !request.contains("authorization:"));
            client.write_all(headers.as_bytes()).unwrap();
            let _ = client.write_all(&data);
        });
        timeout(
            DEADLINE,
            download(
                &format!("http://localhost:{port}/rss.xml"),
                &port.to_string(),
            ),
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn returns_only_feed_text_and_never_follows_redirects() {
        assert_eq!(serve_once("200 OK", b"<rss/>").await.unwrap(), "<rss/>");
        assert_eq!(
            serve_once("302 Found\r\nLocation: https://example.com/", b"")
                .await
                .unwrap_err()
                .status,
            422
        );
        assert_eq!(
            serve_once("404 Not Found", b"missing")
                .await
                .unwrap_err()
                .status,
            404
        );
    }

    #[tokio::test]
    async fn enforces_decoded_byte_limit() {
        assert_eq!(
            serve_once("200 OK", &vec![b'a'; MAX_BYTES + 1])
                .await
                .unwrap_err()
                .status,
            413
        );
    }
}
