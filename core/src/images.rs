//! Item and ship pictures from the Star Citizen Wiki, downloaded once and kept
//! in the app's data folder (`images\`). Pictures belong to Cloud Imperium;
//! the app credits the Star Citizen Wiki wherever it shows them.

use base64::Engine as _;
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::Duration;

/// Largest picture we'll download.
const MAX_BYTES: usize = 6 * 1024 * 1024;

/// Only fetch from the wiki's own hosts (and RSI, which some ship entries link to).
/// Where the Bastion team's item pictures are served from.
pub const ITEM_PICTURES: &str = "https://ksbbkmvgcuqknfjxftxy.supabase.co/storage/v1/object/public/item-images/";

pub fn allowed(url: &str) -> bool {
    const HOSTS: [&str; 5] = [
        // Pictures the Bastion team added for items (public, read only).
        ITEM_PICTURES,
        "https://media.starcitizen.tools/",
        "https://api.star-citizen.wiki/",
        "https://robertsspaceindustries.com/",
        "https://media.robertsspaceindustries.com/",
    ];
    HOSTS.iter().any(|h| url.starts_with(h)) && !url.contains("..")
}

fn mime_for(name: &str) -> &'static str {
    let l = name.to_ascii_lowercase();
    if l.ends_with(".png") {
        "image/png"
    } else if l.ends_with(".jpg") || l.ends_with(".jpeg") {
        "image/jpeg"
    } else {
        "image/webp"
    }
}

/// File name for a picture address: a hash plus the picture's own extension.
pub fn file_name(url: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    url.hash(&mut h);
    let path = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    let ext = [".webp", ".png", ".jpeg", ".jpg"].into_iter().find(|e| path.ends_with(e)).unwrap_or(".webp");
    format!("{:016x}{ext}", h.finish())
}

/// The wiki's smaller copy of a picture, as the app's lists ask for it:
/// ".../thumb/a/ab/Name.webp/640px-Name.webp" -> ".../160px-Name.webp".
pub fn small_url(url: &str, px: u32) -> String {
    if !url.contains("/thumb/") {
        return url.to_string();
    }
    let (path, q) = match url.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (url, None),
    };
    let Some((dir, file)) = path.rsplit_once('/') else { return url.to_string() };
    let Some((size, rest)) = file.split_once("px-") else { return url.to_string() };
    if size.is_empty() || !size.chars().all(|c| c.is_ascii_digit()) {
        return url.to_string();
    }
    let small = format!("{dir}/{px}px-{rest}");
    match q {
        Some(q) => format!("{small}?{q}"),
        None => small,
    }
}

pub struct Images {
    dir: PathBuf,
    http: reqwest::Client,
    inflight: tokio::sync::Mutex<HashSet<String>>,
}

impl Images {
    pub fn new(dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        Self {
            dir,
            http: reqwest::Client::builder()
                .user_agent("Bastion (Star Citizen companion app)")
                .timeout(Duration::from_secs(20))
                .build()
                .expect("http client"),
            inflight: tokio::sync::Mutex::new(HashSet::new()),
        }
    }

    pub fn dir(&self) -> &std::path::Path {
        &self.dir
    }

    /// Make sure a picture is saved on disk (downloading it the first time) and
    /// return its file name in the pictures folder. `None` if it isn't a wiki
    /// picture or can't be fetched.
    pub async fn ensure(&self, url: &str) -> Option<String> {
        let url = url.trim();
        if !allowed(url) {
            return None;
        }
        let name = file_name(url);
        let path = self.dir.join(&name);
        if tokio::fs::metadata(&path).await.map(|m| m.len() > 0).unwrap_or(false) {
            return Some(name);
        }
        {
            let mut f = self.inflight.lock().await;
            if !f.insert(name.clone()) {
                drop(f);
                // Someone else is fetching it: wait for them (up to ~20 s).
                for _ in 0..80 {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    if !self.inflight.lock().await.contains(&name) {
                        break;
                    }
                }
                return tokio::fs::metadata(&path).await.ok().filter(|m| m.len() > 0).map(|_| name);
            }
        }
        let got = self.download(url).await;
        let ok = match got {
            Ok(b) => {
                let tmp = path.with_extension("part");
                tokio::fs::write(&tmp, &b).await.is_ok() && tokio::fs::rename(&tmp, &path).await.is_ok()
            }
            Err(e) => {
                crate::applog::warn(&format!("Picture download failed ({url}): {e}"));
                false
            }
        };
        self.inflight.lock().await.remove(&name);
        ok.then_some(name)
    }

    /// The picture as a `data:` address the window can show.
    pub async fn data_url(&self, url: &str) -> Option<String> {
        let name = self.ensure(url).await?;
        let bytes = tokio::fs::read(self.dir.join(&name)).await.ok()?;
        Some(format!("data:{};base64,{}", mime_for(&name), base64::engine::general_purpose::STANDARD.encode(bytes)))
    }

    /// A saved picture's bytes and type, by file name (for the window's picture
    /// address). Only plain names of files in the pictures folder are served.
    pub fn read_saved(&self, name: &str) -> Option<(Vec<u8>, &'static str)> {
        let name = name.trim_start_matches('/');
        let (stem, ext) = name.rsplit_once('.')?;
        let ok = stem.len() == 16 && stem.chars().all(|c| c.is_ascii_hexdigit()) && ["webp", "png", "jpg", "jpeg"].contains(&ext);
        if !ok {
            return None;
        }
        Some((std::fs::read(self.dir.join(name)).ok()?, mime_for(name)))
    }

    async fn download(&self, url: &str) -> anyhow::Result<Vec<u8>> {
        let resp = self.http.get(url).send().await?.error_for_status()?;
        let ct = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        if !ct.is_empty() && !ct.starts_with("image/") {
            anyhow::bail!("not a picture ({ct})");
        }
        if resp.content_length().unwrap_or(0) as usize > MAX_BYTES {
            anyhow::bail!("picture too large");
        }
        let b = resp.bytes().await?;
        if b.len() > MAX_BYTES {
            anyhow::bail!("picture too large");
        }
        Ok(b.to_vec())
    }

    /// The saved file for a picture, without downloading anything.
    pub fn saved_name(&self, url: &str) -> Option<String> {
        let url = url.trim();
        if !allowed(url) {
            return None;
        }
        let name = file_name(url);
        std::fs::metadata(self.dir.join(&name)).ok().filter(|m| m.len() > 0).map(|_| name)
    }

    /// Is this picture saved already?
    pub fn has(&self, url: &str) -> bool {
        std::fs::metadata(self.dir.join(file_name(url.trim()))).map(|m| m.len() > 0).unwrap_or(false)
    }

    /// Number of saved pictures.
    pub fn count(&self) -> usize {
        std::fs::read_dir(&self.dir).map(|d| d.flatten().filter(|e| e.path().extension().map(|x| x != "part").unwrap_or(false)).count()).unwrap_or(0)
    }

    /// Space used by saved pictures, in bytes.
    pub fn size(&self) -> u64 {
        std::fs::read_dir(&self.dir)
            .map(|d| d.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum())
            .unwrap_or(0)
    }

    /// Delete every saved picture (they're downloaded again when needed).
    pub fn clear(&self) -> usize {
        let mut n = 0;
        if let Ok(d) = std::fs::read_dir(&self.dir) {
            for e in d.flatten() {
                if std::fs::remove_file(e.path()).is_ok() {
                    n += 1;
                }
            }
        }
        n
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_wiki_hosts() {
        assert!(allowed("https://media.starcitizen.tools/thumb/3/3c/A.jpg/640px-A.jpg.webp"));
        assert!(!allowed("https://evil.example/x.png"));
        assert!(!allowed("file:///C:/Windows/x.png"));
        assert!(!allowed("https://media.starcitizen.tools/../x.png"));
        assert!(file_name("https://m/x.jpg?abc").ends_with(".jpg"));
        assert!(file_name("https://m/x").ends_with(".webp"));
        assert_ne!(file_name("https://m/a.png"), file_name("https://m/b.png"));
    }

    #[tokio::test]
    async fn serves_saved_pictures_without_network() {
        let dir = tempfile::tempdir().unwrap();
        let im = Images::new(dir.path().to_path_buf());
        let url = "https://media.starcitizen.tools/a/b/Helmet.png";
        std::fs::write(dir.path().join(file_name(url)), [137u8, 80, 78, 71]).unwrap();
        let d = im.data_url(url).await.unwrap();
        assert!(d.starts_with("data:image/png;base64,iVBORw"));
        assert!(im.data_url("https://evil.example/x.png").await.is_none());
        let name = im.ensure(url).await.unwrap();
        assert_eq!(im.read_saved(&format!("/{name}")).unwrap().1, "image/png");
        assert!(im.read_saved("../secret.png").is_none() && im.read_saved("abc.png").is_none());
        assert_eq!(im.clear(), 1);
    }
}

#[cfg(test)]
mod small_tests {
    #[test]
    fn small_copies() {
        assert_eq!(
            super::small_url("https://media.starcitizen.tools/thumb/a/ab/P4-AR.webp/640px-P4-AR.webp", 160),
            "https://media.starcitizen.tools/thumb/a/ab/P4-AR.webp/160px-P4-AR.webp"
        );
        assert_eq!(super::small_url("https://media.starcitizen.tools/a/ab/P4-AR.webp", 160), "https://media.starcitizen.tools/a/ab/P4-AR.webp");
    }
}
