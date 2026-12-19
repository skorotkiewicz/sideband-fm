fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "fetch_feed",
        "reader_load",
        "reader_write",
        "reader_migrated",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).unwrap();
}
