//! Bounded readers for Steam text KeyValues and the binary appinfo cache.
//! Record layout: https://github.com/xPaw/SteamAppInfo
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{BufReader, Read, Seek, SeekFrom},
    path::Path,
};

#[derive(Default)]
pub struct Node {
    pub value: String,
    pub children: BTreeMap<String, Node>,
}
impl Node {
    pub fn child(&self, k: &str) -> Option<&Node> {
        self.children.get(k)
    }
    pub fn get(&self, k: &str) -> &str {
        self.child(k).map_or("", |n| &n.value)
    }
}
fn token(s: &mut &str) -> Option<String> {
    loop {
        *s = s.trim_start();
        if s.starts_with("//") {
            *s = s.split_once('\n')?.1;
        } else {
            break;
        }
    }
    if s.starts_with(['{', '}']) {
        let t = s[..1].to_string();
        *s = &s[1..];
        return Some(t);
    }
    let mut it = s.strip_prefix('"')?.chars();
    let mut out = String::new();
    loop {
        match it.next()? {
            '"' => {
                *s = it.as_str();
                return Some(out);
            }
            '\\' => {
                let c = it.next()?;
                if !matches!(c, '\\' | '"') {
                    out.push('\\')
                }
                out.push(c)
            }
            c => out.push(c),
        }
    }
}
fn object(s: &mut &str, level: u8) -> Option<Node> {
    if level > 24 {
        return None;
    }
    let mut n = Node::default();
    loop {
        let key = token(s)?;
        if key == "}" {
            return Some(n);
        }
        let v = token(s)?;
        let item = if v == "{" {
            object(s, level + 1)?
        } else {
            Node {
                value: v,
                ..Default::default()
            }
        };
        n.children.insert(key.to_ascii_lowercase(), item);
    }
}
pub fn read(p: &Path, root: &str) -> Option<Node> {
    let mut s = String::new();
    File::open(p)
        .ok()?
        .take(4_194_305)
        .read_to_string(&mut s)
        .ok()?;
    if s.len() > 4_194_304 {
        return None;
    }
    let mut input = s.trim_start_matches('\u{feff}');
    if !token(&mut input)?.eq_ignore_ascii_case(root) || token(&mut input)? != "{" {
        return None;
    }
    object(&mut input, 0)
}
fn take<'a>(p: &mut &'a [u8], n: usize) -> Option<&'a [u8]> {
    let (v, rest) = p.split_at_checked(n)?;
    *p = rest;
    Some(v)
}
fn number(p: &mut &[u8]) -> Option<u32> {
    Some(u32::from_le_bytes(take(p, 4)?.try_into().ok()?))
}
fn string<'a>(p: &mut &'a [u8]) -> Option<&'a str> {
    let len = p.iter().position(|b| *b == 0)?;
    std::str::from_utf8(&take(p, len + 1)?[..len]).ok()
}
fn binary(p: &mut &[u8], names: Option<&[&str]>, level: u8, budget: &mut usize) -> Option<Node> {
    if level > 32 {
        return None;
    }
    let mut n = Node::default();
    loop {
        *budget = budget.checked_sub(1)?;
        let kind = take(p, 1)?[0];
        if kind == 8 {
            return Some(n);
        }
        let key = match names {
            Some(list) => *list.get(number(p)? as usize)?,
            None => string(p)?,
        };
        let item = match kind {
            0 => binary(p, names, level + 1, budget)?,
            1 => Node {
                value: string(p)?.to_owned(),
                ..Default::default()
            },
            2..=4 | 6 => {
                take(p, 4)?;
                continue;
            }
            7 | 10 => {
                take(p, 8)?;
                continue;
            }
            _ => return None,
        };
        n.children.insert(key.to_ascii_lowercase(), item);
    }
}
#[derive(Default)]
pub struct Info {
    pub kind: String,
    pub launches: BTreeSet<String>,
}
fn decode(mut data: &[u8], names: Option<&[&str]>) -> Option<Info> {
    let tree = binary(&mut data, names, 0, &mut 60000)?;
    let app = tree.child("appinfo").unwrap_or(&tree);
    let common = app.child("common")?;
    let mut result = Info {
        kind: common.get("type").to_lowercase(),
        ..Default::default()
    };
    if let Some(entries) = app.child("config").and_then(|n| n.child("launch")) {
        for e in entries.children.values() {
            let os = e.child("config").map_or("", |c| c.get("oslist"));
            let exe = e.get("executable").replace('\\', "/");
            if (os.is_empty() || os.contains("windows"))
                && exe.to_ascii_lowercase().ends_with(".exe")
            {
                result.launches.insert(exe);
            }
        }
    }
    Some(result)
}
fn table(p: &mut &[u8], count: u32) -> Option<Vec<String>> {
    if count > 500000 {
        return None;
    }
    (0..count).map(|_| string(p).map(str::to_owned)).collect()
}
fn block(r: &mut impl Read, len: usize) -> Option<Vec<u8>> {
    if len > 32 * 1024 * 1024 {
        return None;
    }
    let mut buf = vec![0; len];
    r.read_exact(&mut buf).ok()?;
    Some(buf)
}
fn legacy(path: &Path, ids: &BTreeSet<u32>, out: &mut BTreeMap<u32, Info>) -> Option<()> {
    let mut r = BufReader::new(File::open(path).ok()?);
    let h = block(&mut r, 8)?;
    let magic = number(&mut &h[..])?;
    if !(0x07564427..=0x07564429).contains(&magic) {
        return None;
    }
    let strings = if h[0] == 41 {
        let offset = u64::from_le_bytes(block(&mut r, 8)?.try_into().ok()?);
        let len = r.get_ref().metadata().ok()?.len().checked_sub(offset)?;
        r.seek(SeekFrom::Start(offset)).ok()?;
        let buf = block(&mut r, len.try_into().ok()?)?;
        let mut p = &buf[..];
        let count = number(&mut p)?;
        r.seek(SeekFrom::Start(16)).ok()?;
        Some(table(&mut p, count)?)
    } else {
        None
    };
    let names = strings
        .as_ref()
        .map(|s| s.iter().map(String::as_str).collect::<Vec<_>>());
    for _ in 0..500000 {
        let header = block(&mut r, 8)?;
        let mut p = &header[..];
        let id = number(&mut p)?;
        if id == 0 {
            break;
        }
        let size = number(&mut p)? as usize;
        if !ids.contains(&id) {
            r.seek_relative(size as i64).ok()?;
            continue;
        }
        let b = block(&mut r, size)?;
        if let Some(info) = decode(b.get(if h[0] == 39 { 40 } else { 60 }..)?, names.as_deref()) {
            out.insert(id, info);
        }
    }
    Some(())
}
fn shard(path: &Path, ids: &BTreeSet<u32>, out: &mut BTreeMap<u32, Info>) -> Option<()> {
    let mut r = File::open(path).ok()?;
    let h = block(&mut r, 44)?;
    let mut p = &h[16..];
    let count = number(&mut p)?;
    let len = number(&mut p)? as usize;
    let strings = number(&mut p)?;
    let bytes = number(&mut p)? as usize;
    let index = block(&mut r, len)?;
    let mut p = &index[..];
    let mut wanted = vec![];
    for _ in 0..count {
        let id = number(&mut p)?;
        let offset = number(&mut p)?;
        let size = number(&mut p)?;
        let skip = number(&mut p)?;
        take(&mut p, skip as usize)?;
        if ids.contains(&id) {
            wanted.push((id, offset, size));
        }
    }
    if wanted.is_empty() {
        return Some(());
    }
    let buf = block(&mut r, bytes)?;
    let keys = table(&mut &buf[..], strings)?;
    let names = keys.iter().map(String::as_str).collect::<Vec<_>>();
    for (id, offset, size) in wanted {
        r.seek(SeekFrom::Start((44 + len + bytes) as u64 + offset as u64))
            .ok()?;
        let b = block(&mut r, size as usize)?;
        if let Some(info) = decode(b.get(20..)?, Some(&names)) {
            out.insert(id, info);
        }
    }
    Some(())
}
pub fn metadata(root: &Path, ids: &BTreeSet<u32>) -> BTreeMap<u32, Info> {
    let mut out = BTreeMap::new();
    let cache = root.join("appcache");
    if ids.is_empty() {
        return out;
    }
    let shards: BTreeSet<_> = ids
        .iter()
        .map(|&id| {
            let a = (id ^ (id >> 16)).wrapping_mul(0x85ebca6b);
            let b = (a ^ (a >> 13)).wrapping_mul(0xc2b2ae35);
            (b ^ (b >> 16)) as u8
        })
        .collect();
    for i in shards {
        let path = cache.join(format!("appinfo/appinfo_{i:02x}.vdf"));
        if path.is_file() {
            shard(&path, ids, &mut out);
        }
    }
    if out.len() != ids.len() && fs::metadata(cache.join("appinfo.vdf")).is_ok() {
        legacy(&cache.join("appinfo.vdf"), ids, &mut out);
    }
    out
}
