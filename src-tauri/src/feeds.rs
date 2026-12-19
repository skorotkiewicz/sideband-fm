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
const MAX_REDIRECTS: usize = 5;
const DEADLINE: Duration = Duration::from_secs(9);

// Keep these in sync with src/network/feed-fetch.ts: no LAN, special use, translation,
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

#[derive(Debug, Serialize)]
pub struct Reply {
    status: u16,
    body: String,
    #[serde(rename = "finalUrl", skip_serializing_if = "Option::is_none")]
    final_url: Option<String>,
}

fn reply(status: u16, body: impl Into<String>) -> Reply {
    Reply {
        status,
        body: body.into(),
        final_url: None,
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

// Fix the scope from the URL supplied by the user or saved subscription.
// A redirect can never promote a public request to a local one.
fn is_local(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1"))
}

async fn destination(start: &Url, url: &Url) -> Result<Vec<SocketAddr>, Reply> {
    let host = url
        .host_str()
        .ok_or_else(|| reply(400, "Invalid feed URL."))?;
    if url.as_str().len() > 8192
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(reply(400, "Invalid feed URL."));
    }
    if is_local(start) {
        if url.scheme() != "http" || url.origin() != start.origin() {
            return Err(reply(
                403,
                "Local feeds must stay on the original HTTP host and port.",
            ));
        }
        if url.query().is_some() || !preview_file(url.path()) {
            // A missing homepage must not stop discovery at conventional paths.
            return Err(reply(
                404,
                "Local access only serves public Sideband files and rss.xml, atom.xml or feed.xml.",
            ));
        }
        let port = url
            .port_or_known_default()
            .filter(|p| *p != 0)
            .ok_or_else(|| reply(400, "Invalid local port."))?;
        return Ok(vec![SocketAddr::from(([127, 0, 0, 1], port))]);
    }
    if is_local(url) || url.scheme() != "https" || url.port().is_some() {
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

async fn download(raw: &str) -> Result<Reply, Reply> {
    if raw.len() > 8192 {
        return Err(reply(400, "Feed URL too long."));
    }
    let start = Url::parse(raw).map_err(|_| reply(400, "Invalid feed URL."))?;
    let mut url = start.clone();
    for hop in 0..=MAX_REDIRECTS {
        let addrs = destination(&start, &url).await?;
        // Every hop gets a fresh connection pinned to its own validated DNS
        // results. The original hostname stays in the URL for Host and TLS.
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .resolve_to_addrs(url.host_str().unwrap(), &addrs)
            .build()
            .map_err(unavailable)?;
        let res = client.get(url.clone()).send().await.map_err(unavailable)?;
        if matches!(res.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            if hop == MAX_REDIRECTS {
                return Err(reply(422, "Too many feed redirects."));
            }
            url = res
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|location| location.to_str().ok())
                .and_then(|location| url.join(location).ok())
                .ok_or_else(|| reply(422, "Invalid feed redirect."))?;
            url.set_fragment(None);
            continue;
        }
        if !res.status().is_success() {
            return Err(reply(
                404,
                format!("Station unavailable (HTTP {}).", res.status().as_u16()),
            ));
        }
        let mut result = reply(200, read_body(res).await?);
        if hop > 0 {
            result.final_url = Some(url.into());
        }
        return Ok(result);
    }
    unreachable!()
}

async fn read_body(mut res: reqwest::Response) -> Result<String, Reply> {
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
    match timeout(DEADLINE, download(&url)).await {
        Ok(Ok(response) | Err(response)) => response,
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
    async fn explicit_local_feeds_allow_any_valid_port_but_only_feed_paths() {
        for (port, path) in [
            (80, "/rss.xml"),
            (3002, "/public/atom.xml"),
            (4321, "/sideband/events.json"),
            (8080, "/public/sideband/feed.json"),
            (65535, "/.well-known/sideband.json"),
        ] {
            let url = Url::parse(&format!("http://localhost:{port}{path}")).unwrap();
            assert_eq!(
                destination(&url, &url).await.unwrap(),
                vec![SocketAddr::from(([127, 0, 0, 1], port))]
            );
        }
        for raw in [
            "file:///etc/hosts",
            "http://example.org/rss.xml",
            "https://example.org:8080/",
            "https://[::1]/",
            "https://10.1.2.3/",
            "https://user:pass@example.org/",
            "http://localhost:0/rss.xml",
            "http://127.0.0.1:3001/.sideband/secret",
            "http://localhost:3001//rss.xml",
            "http://localhost:3002/rss.xml?debug",
            "http://localhost:3002/rss.xml#test",
        ] {
            let url = Url::parse(raw).unwrap();
            assert!(destination(&url, &url).await.is_err(), "{url}");
        }
    }

    #[tokio::test]
    async fn public_redirects_stay_public_and_https() {
        let start = Url::parse("https://example.org/rss.xml").unwrap();
        let other = Url::parse("https://1.1.1.1/atom.xml").unwrap();
        assert_eq!(
            destination(&start, &other).await.unwrap(),
            ["1.1.1.1:443".parse::<SocketAddr>().unwrap()]
        );
        for raw in [
            "http://localhost:3002/rss.xml",
            "https://127.0.0.1/sideband/feed.json",
            "https://[::1]/",
            "https://192.168.0.1/",
            "https://169.254.169.254/",
            "http://example.org/",
            "https://example.org:8080/",
        ] {
            assert_eq!(
                destination(&start, &Url::parse(raw).unwrap())
                    .await
                    .unwrap_err()
                    .status,
                403,
                "{raw}"
            );
        }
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
            download(&format!("http://localhost:{port}/rss.xml")),
        )
        .await
        .unwrap()
        .map(|r| r.body)
    }

    #[tokio::test]
    async fn local_redirects_cannot_switch_origin_or_read_arbitrary_files() {
        assert_eq!(serve_once("200 OK", b"<rss/>").await.unwrap(), "<rss/>");
        for target in [
            "https://example.com/",
            "http://localhost:80/rss.xml",
            "http://127.0.0.1:80/rss.xml",
        ] {
            assert_eq!(
                serve_once(&format!("302 Found\r\nLocation: {target}"), b"")
                    .await
                    .unwrap_err()
                    .status,
                403
            );
        }
        assert_eq!(
            serve_once("302 Found\r\nLocation: /.sideband/secret", b"")
                .await
                .unwrap_err()
                .status,
            404
        );
        assert_eq!(serve_once("302 Found", b"").await.unwrap_err().status, 422);
        assert_eq!(
            serve_once("404 Not Found", b"missing")
                .await
                .unwrap_err()
                .status,
            404
        );
    }

    #[tokio::test]
    async fn follows_relative_redirects_on_the_selected_local_port_and_bounds_loops() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            for i in 0..MAX_REDIRECTS + 3 {
                let (mut client, _) = server.accept().unwrap();
                let mut req = [0; 1024];
                let n = client.read(&mut req).unwrap();
                let request = String::from_utf8_lossy(&req[..n]);
                let response = if i == 1 {
                    assert!(request.starts_with("GET /atom.xml "));
                    "200 OK\r\nContent-Length: 7\r\n\r\n<feed/>"
                } else {
                    "307 Temporary Redirect\r\nLocation: atom.xml\r\nContent-Length: 0\r\n\r\n"
                };
                write!(client, "HTTP/1.1 {response}").unwrap();
            }
        });
        let result = fetch_feed(format!("{base}/rss.xml")).await;
        assert_eq!(result.status, 200);
        assert_eq!(result.body, "<feed/>");
        assert_eq!(result.final_url, Some(format!("{base}/atom.xml")));
        let looped = fetch_feed(format!("{base}/atom.xml")).await;
        assert_eq!(looped.status, 422);
        assert_eq!(looped.body, "Too many feed redirects.");
        worker.join().unwrap();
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
