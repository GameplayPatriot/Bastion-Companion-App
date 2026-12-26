//! Telemetry schema handling.
//!
//! The game's gRPC server doesn't answer reflection requests, but protobuf's
//! C++ runtime embeds every compiled `.proto` file in the executable as a
//! serialized `FileDescriptorProto`. We scan StarCitizen.exe for those, keep
//! the file that declares the telemetry service plus its imports, and save
//! them as a standard `.protoset` (a serialized `FileDescriptorSet`).

use anyhow::{anyhow, bail, Context, Result};
use prost::Message;
use prost_reflect::{DescriptorPool, MethodDescriptor};
use prost_types::{FileDescriptorProto, FileDescriptorSet};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

pub const SERVICE_NAME: &str = "GameTelemetryService";

#[derive(Debug, Clone, serde::Serialize)]
pub struct ExtractReport {
    pub files_found: usize,
    pub files_saved: Vec<String>,
    pub service: String,
    pub method: String,
}

/// Find every embedded FileDescriptorProto in a binary blob.
pub fn scan_descriptors(data: &[u8]) -> Vec<FileDescriptorProto> {
    let mut out: BTreeMap<String, FileDescriptorProto> = BTreeMap::new();
    for hit in memchr::memmem::find_iter(data, b".proto") {
        let end = hit + 6;
        // The name is field 1: tag 0x0A, one length byte, then the path.
        for name_len in 1..=127usize {
            if name_len + 2 > end {
                break;
            }
            let name_start = end - name_len;
            let byte = data[name_start];
            if !is_path_byte(byte) {
                break; // walking further back can only cross a non-path byte
            }
            if data[name_start - 1] as usize != name_len || data[name_start - 2] != 0x0A {
                continue;
            }
            let start = name_start - 2;
            if let Some(fdp) = decode_at(data, start) {
                out.entry(fdp.name().to_string()).or_insert(fdp);
                break;
            }
        }
    }
    out.into_values().collect()
}

fn is_path_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'/' | b'-')
}

fn read_varint(data: &[u8], mut p: usize) -> Option<(u64, usize)> {
    let mut v: u64 = 0;
    for shift in (0..64).step_by(7) {
        let b = *data.get(p)?;
        p += 1;
        v |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            return Some((v, p));
        }
    }
    None
}

/// Walk the fields of a FileDescriptorProto starting at `start` to find where
/// it plausibly ends, then decode the longest prefix that parses cleanly.
fn decode_at(data: &[u8], start: usize) -> Option<FileDescriptorProto> {
    let mut p = start;
    let mut bounds = Vec::new();
    let mut first = true;
    while let Some((tag, np)) = read_varint(data, p) {
        let field = tag >> 3;
        let wt = tag & 7;
        if (first && tag != 0x0A) || (!first && field == 1) {
            break;
        }
        let ok = match field {
            2..=9 | 12 => wt == 2,
            1 => wt == 2,
            10 | 11 => wt == 0 || wt == 2,
            14 => wt == 0,
            _ => false,
        };
        if !ok {
            break;
        }
        let next = match wt {
            0 => read_varint(data, np)?.1,
            2 => {
                let (len, lp) = read_varint(data, np)?;
                if len > 16 * 1024 * 1024 || lp + len as usize > data.len() {
                    break;
                }
                lp + len as usize
            }
            _ => break,
        };
        p = next;
        bounds.push(p);
        first = false;
    }
    for &end in bounds.iter().rev() {
        if let Ok(fdp) = FileDescriptorProto::decode(&data[start..end]) {
            if fdp.name().ends_with(".proto") {
                return Some(fdp);
            }
        }
    }
    None
}

/// Keep the file that declares the telemetry service and everything it imports.
pub fn select_telemetry_files(all: Vec<FileDescriptorProto>) -> Result<Vec<FileDescriptorProto>> {
    let by_name: BTreeMap<String, FileDescriptorProto> =
        all.into_iter().map(|f| (f.name().to_string(), f)).collect();
    let root = by_name
        .values()
        .find(|f| f.service.iter().any(|s| s.name() == SERVICE_NAME))
        .or_else(|| {
            by_name
                .values()
                .find(|f| f.service.iter().any(|s| s.name().contains("Telemetry")))
        })
        .ok_or_else(|| anyhow!("No telemetry service found in the game files"))?
        .name()
        .to_string();

    // Depth-first so dependencies come before the files that use them.
    let mut ordered = Vec::new();
    let mut seen = HashSet::new();
    fn visit(
        name: &str,
        by_name: &BTreeMap<String, FileDescriptorProto>,
        seen: &mut HashSet<String>,
        ordered: &mut Vec<FileDescriptorProto>,
    ) {
        if !seen.insert(name.to_string()) {
            return;
        }
        if let Some(f) = by_name.get(name) {
            for dep in &f.dependency {
                visit(dep, by_name, seen, ordered);
            }
            ordered.push(f.clone());
        }
    }
    visit(&root, &by_name, &mut seen, &mut ordered);
    Ok(ordered)
}

/// Build a pool from files. Google's well-known types come from prost-reflect,
/// so any copies found in the exe are skipped.
pub fn pool_from_files(files: Vec<FileDescriptorProto>) -> Result<DescriptorPool> {
    let mut pool = DescriptorPool::global();
    let files: Vec<_> = files
        .into_iter()
        .filter(|f| !f.name().starts_with("google/protobuf/"))
        .collect();
    pool.add_file_descriptor_protos(files)
        .context("The telemetry schema is incomplete or invalid")?;
    Ok(pool)
}

/// CIG's official telemetry schema (Star Citizen SDK, game 5.0.0), built in.
/// See core/schema/cig-sdk for the source files and their licence.
pub const OFFICIAL_SCHEMA: &[u8] = include_bytes!("../schema/official.protoset");

pub fn load_official() -> Result<DescriptorPool> {
    let set = FileDescriptorSet::decode(OFFICIAL_SCHEMA).context("The built-in schema is broken")?;
    pool_from_files(set.file)
}

pub fn load_protoset(path: &Path) -> Result<DescriptorPool> {
    let bytes = std::fs::read(path).with_context(|| format!("Can't read schema file {}", path.display()))?;
    let set = FileDescriptorSet::decode(bytes.as_slice()).context("Schema file is not a valid .protoset")?;
    pool_from_files(set.file)
}

/// Find the server-streaming telemetry method (TelemetryStream).
pub fn find_stream_method(pool: &DescriptorPool) -> Result<MethodDescriptor> {
    let mut candidates: Vec<MethodDescriptor> = pool
        .services()
        .filter(|s| s.name() == SERVICE_NAME || s.name().contains("Telemetry"))
        .flat_map(|s| s.methods().collect::<Vec<_>>())
        .filter(|m| m.is_server_streaming() && !m.is_client_streaming())
        .collect();
    candidates.sort_by_key(|m| if m.name() == "TelemetryStream" { 0 } else { 1 });
    candidates
        .into_iter()
        .next()
        .ok_or_else(|| anyhow!("The schema has no streaming telemetry method"))
}

/// A unary method of the telemetry service by name (TriggerGameAction, ListTriggerableActions).
/// Older schemas don't have them.
pub fn find_method(pool: &DescriptorPool, name: &str) -> Result<MethodDescriptor> {
    pool.services()
        .filter(|s| s.name() == SERVICE_NAME || s.name().contains("Telemetry"))
        .flat_map(|s| s.methods().collect::<Vec<_>>())
        .find(|m| m.name() == name && !m.is_server_streaming() && !m.is_client_streaming())
        .ok_or_else(|| anyhow!("This game's telemetry has no {name}"))
}

/// Scan an executable and write the telemetry `.protoset` to `out`.
pub fn extract_from_exe(exe: &Path, out: &Path) -> Result<ExtractReport> {
    let file = std::fs::File::open(exe)
        .with_context(|| format!("Can't open {} — check the game folder in Settings", exe.display()))?;
    // SAFETY: read-only map of a file we don't modify.
    let map = unsafe { memmap2::Mmap::map(&file)? };
    extract_from_bytes(&map, out)
}

pub fn extract_from_bytes(data: &[u8], out: &Path) -> Result<ExtractReport> {
    let all = scan_descriptors(data);
    let found = all.len();
    if found == 0 {
        bail!("No protobuf schemas found in that file");
    }
    let files = select_telemetry_files(all)?;
    let pool = pool_from_files(files.clone())?;
    let method = find_stream_method(&pool)?;
    let set = FileDescriptorSet { file: files.clone() };
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(out, set.encode_to_vec())?;
    Ok(ExtractReport {
        files_found: found,
        files_saved: files.iter().map(|f| f.name().to_string()).collect(),
        service: method.parent_service().full_name().to_string(),
        method: method.name().to_string(),
    })
}

#[cfg(test)]
mod official_tests {
    #[test]
    fn the_built_in_schema_is_cigs_official_one() {
        let pool = super::load_official().unwrap();
        let m = super::find_stream_method(&pool).unwrap();
        assert_eq!(m.parent_service().full_name(), "sc.game.telemetry.v1.GameTelemetryService");
        assert_eq!(m.name(), "TelemetryStream");
        let out = m.output();
        for f in ["header", "actor", "vehicle", "game", "events"] {
            assert!(out.get_field_by_name(f).is_some(), "{f}");
        }
    }
}
