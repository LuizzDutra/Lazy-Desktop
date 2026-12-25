fn main() {
    // Rebuild the embedded Windows resources when the icons are regenerated.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
