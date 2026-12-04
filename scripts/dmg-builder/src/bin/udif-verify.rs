//! Verify a DMG written by `taskio-dmg`: parse the UDIF container, list its
//! partitions, validate the koly trailer, checksums and block maps, then
//! optionally extract the main HFS+ image.
//!
//! Usage: udif-verify <file.dmg> [--extract out.hfs]

use anyhow::{bail, Result};
use disk_core::filesystem::Filesystem;
use fs_mac::hfsplus::HfsPlusFilesystem;
use std::fs::{self, File};
use std::path::PathBuf;
use udif::DmgArchive;

fn main() {
    if let Err(err) = run() {
        eprintln!("error: {err:#}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let path = args.next().unwrap_or_else(|| {
        eprintln!("Usage: udif-verify <file.dmg> [--extract out.hfs]");
        std::process::exit(2);
    });
    let mut extract: Option<PathBuf> = None;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--extract" => {
                extract = Some(PathBuf::from(
                    args.next()
                        .ok_or_else(|| anyhow::anyhow!("--extract needs a path"))?,
                ));
            }
            other => bail!("unknown argument: {other}"),
        }
    }

    let mut archive = DmgArchive::open(&path)?;
    let partitions = archive.partitions();
    if partitions.is_empty() {
        bail!("DMG has no partitions");
    }

    println!("DMG: {path}");
    for partition in &partitions {
        println!(
            "  {}  id={}  {} sectors  {} bytes  ({} compressed)",
            partition.name,
            partition.id,
            partition.sectors,
            partition.size,
            partition.compressed_size,
        );
    }

    let main = archive.main_partition_id()?;
    let info = partitions
        .iter()
        .find(|p| p.id == main)
        .ok_or_else(|| anyhow::anyhow!("main partition {main} missing from table"))?;
    let stats = archive.stats();
    println!(
        "Main partition {main}: {} sectors ({} bytes)",
        info.sectors, info.size
    );
    println!(
        "Data fork: {} bytes, {} partitions, {} sectors",
        stats.data_fork_length, stats.partition_count, stats.sector_count
    );

    if let Some(out) = extract {
        archive.extract_main_partition_to_file(&out)?;
        let written = fs::metadata(&out)?.len();
        println!("Extracted {} bytes to {}", written, out.display());
        let data = fs::read(&out)?;
        if data.len() < 1536 {
            bail!("extracted image is too small");
        }
        let signature = u16::from_be_bytes([data[1024], data[1025]]);
        if signature != 0x482b && signature != 0x4858 {
            bail!("main partition is not HFS+ (signature 0x{signature:04x})");
        }
        println!("Main partition: HFS+ 0x{signature:04x}");

        let file = File::open(&out)?;
        let mut volume = HfsPlusFilesystem::open(file, 0)?;
        let report = volume
            .fsck()
            .ok_or_else(|| anyhow::anyhow!("HFS+ checker unavailable"))??;
        println!(
            "fsck: {} files, {} directories, {} errors, {} warnings",
            report.stats.files_checked,
            report.stats.directories_checked,
            report.errors.len(),
            report.warnings.len()
        );
        for issue in report.errors.iter().chain(report.warnings.iter()) {
            println!("  [{}] {}", issue.code, issue.message);
        }
        if !report.is_clean() {
            bail!("HFS+ volume failed fsck");
        }
    }
    Ok(())
}
