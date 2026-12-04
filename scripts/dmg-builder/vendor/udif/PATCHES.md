# Local patches to `udif` 0.4.2

Vendored so Taskio's Linux/CI DMG build produces a standards-compliant image.

## koly trailer layout

Apple's `UDIFResourceFile` (koly) has a **120-byte** `Reserved1` field after
`XMLLength`, followed by the master checksum at offset **352**:

```
232  Reserved1[120]
352  ChecksumType
356  ChecksumSize
360  Checksum[128]
488  ImageVariant
492  SectorCount
500  Reserved2[12]
```

Upstream 0.4.2 declares `reserved` as 64 bytes and writes the master checksum
at offset 296 instead. Its reader uses the same private layout, so round-trips
through `udif` looked fine, but `7-Zip` reported `Headers Error` and macOS
`hdiutil` / DiskImages would reject or misread the image.

Files changed:

- `src/format.rs`: `reserved` is `[u8; 120]`; read/write 120 bytes; the final
  padding is 12 bytes, not 68.
- `src/writer.rs`: build the header with `reserved: [0u8; 120]`.
- `src/tests.rs`: fixture sizes and an assertion pinning the offsets above.

No other format changes. Everything else is the upstream 0.4.2 source (MIT,
see `LICENSE`).
