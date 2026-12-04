//! Build a macOS HFS+ disk image and wrap it in a compressed DMG.
//!
//! This exists so Taskio's `.dmg` can be produced on Linux without `hdiutil`.
//! It uses `fs-mac` for the HFS+ volume and `udif` for the UDIF container.
//! macOS-specific metadata (executable bits, symlinks, bundle bit) is written
//! explicitly; see `patch_catalog` for the two fields `fs-mac` does not set.
//!
//! Usage:
//!   taskio-dmg <source-dir> <output.dmg> [--volume NAME] [--keep-image]
//!              [--compression zlib|bzip2|lzfse|raw]

use anyhow::{bail, Context, Result};
use byteorder::{BigEndian, ByteOrder};
use disk_core::entry::FileEntry;
use disk_core::filesystem::{
    CreateDirectoryOptions, CreateFileOptions, EditableFilesystem, Filesystem,
};
use disk_core::times::UnixTimes;
use fs_mac::hfs_common::{walk_leaf_records, BTreeHeader};
use fs_mac::hfsplus::{write_blank_hfsplus_into, HfsPlusFilesystem};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Seek, SeekFrom, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use udif::{CompressionMethod, DmgBuilder};

const BLOCK_SIZE: u32 = 4096;
const FREE_SPACE_BYTES: u64 = 128 * 1024 * 1024;

fn main() {
    if let Err(err) = run() {
        eprintln!("error: {err:#}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let mut args = std::env::args().skip(1).collect::<Vec<_>>();
    if args.len() < 2 || args.iter().any(|a| a == "-h" || a == "--help") {
        usage();
        std::process::exit(if args.len() < 2 { 2 } else { 0 });
    }

    let source = PathBuf::from(args.remove(0));
    let output = PathBuf::from(args.remove(0));
    let mut volume = "Taskio".to_string();
    let mut keep_image = false;
    let mut compression = CompressionMethod::Zlib;

    while let Some(arg) = args.first().cloned() {
        args.remove(0);
        match arg.as_str() {
            "--volume" => {
                volume = args
                    .first()
                    .cloned()
                    .context("--volume needs a value")?;
                args.remove(0);
            }
            "--keep-image" => keep_image = true,
            "--compression" => {
                let value = args
                    .first()
                    .cloned()
                    .context("--compression needs a value")?;
                args.remove(0);
                compression = match value.as_str() {
                    "zlib" => CompressionMethod::Zlib,
                    "bzip2" => CompressionMethod::Bzip2,
                    "lzfse" => CompressionMethod::Lzfse,
                    "raw" => CompressionMethod::Raw,
                    other => bail!("unknown compression: {other}"),
                };
            }
            other => bail!("unknown argument: {other}"),
        }
    }

    if !source.is_dir() {
        bail!("source is not a directory: {}", source.display());
    }
    if volume.encode_utf16().count() > 27 {
        bail!("volume name must be at most 27 UTF-16 code units");
    }

    let app_name = source
        .file_name()
        .and_then(|n| n.to_str())
        .context("source directory has no UTF-8 name")?
        .to_string();

    let source_bytes = tree_size(&source)?;
    let image_size = round_up(source_bytes + FREE_SPACE_BYTES, BLOCK_SIZE as u64);
    let image_path = output.with_extension("hfs");

    println!(
        "Creating HFS+ image ({:.1} MB) for {}",
        image_size as f64 / 1_048_576.0,
        app_name
    );

    {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(&image_path)
            .with_context(|| format!("creating {}", image_path.display()))?;
        file.set_len(image_size)?;
        write_blank_hfsplus_into(
            &mut &file,
            0,
            image_size,
            BLOCK_SIZE,
            &volume,
            false,
        )
        .context("writing blank HFS+ volume")?;
        file.sync_all()?;
    }

    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&image_path)
        .with_context(|| format!("opening {}", image_path.display()))?;
    let mut fs = HfsPlusFilesystem::open(file, 0).context("opening HFS+ volume")?;
    let root = fs.root().context("reading HFS+ root")?;

    let mut symlinks = HashSet::new();
    let app_entry = add_entry(&mut fs, &root, &source, &mut symlinks)?;
    let app_cnid = app_entry.location as u32;

    // Standard DMG convention: drag the app onto /Applications.
    add_symlink(&mut fs, &root, "Applications", "/Applications", &mut symlinks)?;

    fs.sync_metadata().context("flushing HFS+ metadata")?;
    drop(fs);

    // fs-mac writes regular file data and permissions, but does not expose
    // symlink creation. A symlink on HFS+ is a file with S_IFLNK in fileMode
    // and type/creator 'slnk'/'rhap'; we created the file with that metadata
    // and now flip the type bits. Also mark the .app folder as a bundle so
    // Finder renders it as an application.
    patch_catalog(&image_path, &symlinks, app_cnid)?;

    println!("Building {} DMG", compression_name(compression));
    let image_data = fs::read(&image_path).context("reading raw HFS+ image")?;
    DmgBuilder::new()
        .compression(compression)
        .compression_level(9)
        .add_partition(&volume, image_data)
        .build(&output)
        .with_context(|| format!("writing {}", output.display()))?;

    if !keep_image {
        let _ = fs::remove_file(&image_path);
    }

    let dmg_size = fs::metadata(&output)?.len();
    println!(
        "Wrote {} ({:.1} MB)",
        output.display(),
        dmg_size as f64 / 1_048_576.0
    );
    Ok(())
}

fn usage() {
    eprintln!(
        "Usage: taskio-dmg <source-dir> <output.dmg> [--volume NAME]\n\
         \x20      [--compression zlib|bzip2|lzfse|raw] [--keep-image]"
    );
}

fn compression_name(method: CompressionMethod) -> &'static str {
    match method {
        CompressionMethod::Zlib => "zlib",
        CompressionMethod::Bzip2 => "bzip2",
        CompressionMethod::Lzfse => "lzfse",
        CompressionMethod::Raw => "uncompressed",
    }
}

fn round_up(value: u64, align: u64) -> u64 {
    value.div_ceil(align) * align
}

fn tree_size(path: &Path) -> Result<u64> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Ok(0);
    }
    if meta.is_file() {
        return Ok(meta.len());
    }
    let mut total = 0;
    for entry in fs::read_dir(path)? {
        total += tree_size(&entry?.path())?;
    }
    Ok(total)
}

fn add_entry(
    fs: &mut HfsPlusFilesystem<File>,
    parent: &FileEntry,
    source: &Path,
    symlinks: &mut HashSet<u32>,
) -> Result<FileEntry> {
    let name = source
        .file_name()
        .and_then(|n| n.to_str())
        .with_context(|| format!("non-UTF-8 name: {}", source.display()))?
        .to_string();
    let meta = fs::symlink_metadata(source)?;
    let times = meta.modified().ok().and_then(|t| {
        t.duration_since(UNIX_EPOCH)
            .ok()
            .map(|d| UnixTimes::all(d.as_secs()))
    });

    if meta.file_type().is_symlink() {
        let target = fs::read_link(source)?;
        let target = target
            .to_str()
            .with_context(|| format!("non-UTF-8 symlink target: {}", source.display()))?;
        let mut data = Cursor::new(target.as_bytes());
        let options = CreateFileOptions {
            os_type: Some(*b"slnk"),
            os_creator: Some(*b"rhap"),
            unix_times: times,
            ..Default::default()
        };
        let entry = fs
            .create_file(parent, &name, &mut data, target.len() as u64, &options)
            .with_context(|| format!("creating symlink {}", source.display()))?;
        symlinks.insert(entry.location as u32);
        return Ok(entry);
    }

    if meta.is_dir() {
        let options = CreateDirectoryOptions {
            unix_times: times,
            ..Default::default()
        };
        let entry = fs
            .create_directory(parent, &name, &options)
            .with_context(|| format!("creating directory {}", source.display()))?;
        let mut children = fs::read_dir(source)?
            .collect::<std::io::Result<Vec<_>>>()?;
        children.sort_by_key(|e| e.file_name());
        for child in children {
            add_entry(fs, &entry, &child.path(), symlinks)?;
        }
        fs.set_permissions(&entry, permissions(&meta, 0o755))?;
        return Ok(entry);
    }

    if meta.is_file() {
        let mut file = File::open(source)?;
        let len = meta.len();
        let options = CreateFileOptions {
            unix_times: times,
            ..Default::default()
        };
        let entry = fs
            .create_file(parent, &name, &mut file, len, &options)
            .with_context(|| format!("creating file {}", source.display()))?;
        fs.set_permissions(&entry, permissions(&meta, 0o644))?;
        return Ok(entry);
    }

    bail!("unsupported file type: {}", source.display());
}

fn permissions(meta: &fs::Metadata, fallback: u32) -> u32 {
    let mode = meta.permissions().mode() & 0o7777;
    if mode == 0 {
        fallback
    } else {
        mode
    }
}

fn add_symlink(
    fs: &mut HfsPlusFilesystem<File>,
    parent: &FileEntry,
    name: &str,
    target: &str,
    symlinks: &mut HashSet<u32>,
) -> Result<()> {
    let mut data = Cursor::new(target.as_bytes());
    let options = CreateFileOptions {
        os_type: Some(*b"slnk"),
        os_creator: Some(*b"rhap"),
        ..Default::default()
    };
    let entry = fs
        .create_file(parent, name, &mut data, target.len() as u64, &options)
        .with_context(|| format!("creating symlink {name} -> {target}"))?;
    symlinks.insert(entry.location as u32);
    Ok(())
}

fn patch_catalog(image_path: &Path, symlinks: &HashSet<u32>, app_cnid: u32) -> Result<()> {
    let mut data = fs::read(image_path)?;
    let block_size = be_u32(&data[1024 + 40..]) as u64;
    let catalog_at = 1024 + 272;
    let logical_size = be_u64(&data[catalog_at..]) as usize;
    let total_blocks = be_u32(&data[catalog_at + 12..]) as u64;

    let mut catalog = Vec::with_capacity(logical_size);
    let mut covered = 0u64;
    for i in 0..8 {
        let ext = catalog_at + 16 + i * 8;
        let start = be_u32(&data[ext..]) as u64;
        let count = be_u32(&data[ext + 4..]) as u64;
        if count == 0 {
            continue;
        }
        covered = covered.saturating_add(count);
        let offset = (start * block_size) as usize;
        let len = (count * block_size) as usize;
        if offset + len > data.len() {
            bail!("catalog extent points outside the image");
        }
        catalog.extend_from_slice(&data[offset..offset + len]);
    }
    if covered < total_blocks || catalog.len() < logical_size {
        bail!("catalog fork uses overflow extents; refusing to patch");
    }
    catalog.truncate(logical_size);

    let header = BTreeHeader::read(&catalog);
    let mut patches: Vec<(usize, u16)> = Vec::new();
    let mut seen = 0usize;
    let _: Option<()> = walk_leaf_records(
        &catalog,
        header.first_leaf_node,
        header.node_size as usize,
        |_node, _rec, absolute, record| {
            seen += 1;
            if record.len() < 4 {
                return None;
            }
            let key_len = be_u16(record) as usize;
            let mut body = 2 + key_len;
            if !body.is_multiple_of(2) {
                body += 1;
            }
            if body + 12 > record.len() {
                return None;
            }
            let record_type = BigEndian::read_i16(&record[body..body + 2]);
            let cnid = be_u32(&record[body + 8..]) as u32;
            if record_type == 2
                && symlinks.contains(&cnid)
                && body + 44 <= record.len()
            {
                patches.push((absolute + body + 42, 0o120777));
            } else if record_type == 1
                && cnid == app_cnid
                && body + 58 <= record.len()
            {
                let flags = be_u16(&record[body + 56..]);
                patches.push((absolute + body + 56, flags | 0x2000));
            }
            None
        },
    );

    if seen == 0 || seen != header.leaf_records as usize {
        bail!(
            "catalog walk incomplete ({seen} of {} records)",
            header.leaf_records
        );
    }
    if patches.is_empty() {
        bail!("no catalog records matched; refusing to write an unpatched image");
    }
    for (offset, value) in patches {
        BigEndian::write_u16(&mut catalog[offset..offset + 2], value);
    }

    let mut written = 0usize;
    for i in 0..8 {
        let ext = catalog_at + 16 + i * 8;
        let start = be_u32(&data[ext..]) as u64;
        let count = be_u32(&data[ext + 4..]) as u64;
        if count == 0 || written >= logical_size {
            continue;
        }
        let offset = (start * block_size) as usize;
        let len = ((count * block_size) as usize).min(logical_size - written);
        data[offset..offset + len].copy_from_slice(&catalog[written..written + len]);
        written += len;
    }

    // Rewrite only the catalog extents, leaving the rest of the image intact.
    let mut file = OpenOptions::new().write(true).open(image_path)?;
    file.seek(SeekFrom::Start(0))?;
    file.write_all(&data)?;
    file.sync_all()?;
    Ok(())
}

fn be_u16(bytes: &[u8]) -> u16 {
    BigEndian::read_u16(&bytes[..2])
}

fn be_u32(bytes: &[u8]) -> u32 {
    BigEndian::read_u32(&bytes[..4])
}

fn be_u64(bytes: &[u8]) -> u64 {
    BigEndian::read_u64(&bytes[..8])
}
