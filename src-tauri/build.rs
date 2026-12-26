fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&["desktop"]);
    let mut attributes = tauri_build::Attributes::new().app_manifest(manifest);
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        // GNU windres cannot reliably open paths containing non-ASCII characters.
        let icon = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("dokky.ico");
        println!("cargo:rerun-if-changed=../assets/DokkyApp.ico");
        std::fs::copy("../assets/DokkyApp.ico", &icon).unwrap();
        attributes = attributes.windows_attributes(
            tauri_build::WindowsAttributes::new_without_app_manifest()
                .app_manifest(include_str!("app.manifest"))
                .window_icon_path(icon),
        );
        // Newer MinGW GCC adds a second RT_MANIFEST even when the application
        // supplies one. Preserve the toolchain's other startup and exit objects.
        if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu") {
            let linker = std::env::var_os("RUSTC_LINKER").unwrap_or_else(|| "gcc".into());
            if let Ok(specs) = std::process::Command::new(linker)
                .arg("-dumpspecs")
                .output()
            {
                let specs = String::from_utf8_lossy(&specs.stdout).replace("\r\n", "\n");
                if let Some(rule) = specs
                    .split("\n\n")
                    .find(|s| s.starts_with("*endfile:") && s.contains("default-manifest.o%s"))
                {
                    let path = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap())
                        .join("dokky.specs");
                    std::fs::write(
                        &path,
                        format!(
                            "{}\n\n",
                            rule.replace("%:if-exists(default-manifest.o%s)", "")
                        ),
                    )
                    .unwrap();
                    println!("cargo:rustc-link-arg=-specs={}", path.display());
                }
            }
        }
    }
    tauri_build::try_build(attributes).unwrap();
}
