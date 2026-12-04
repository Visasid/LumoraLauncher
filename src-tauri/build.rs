fn main() {
    println!("cargo:rerun-if-changed=../package.json");
    let package = std::fs::read_to_string("../package.json").expect("read package.json");
    let version = env!("CARGO_PKG_VERSION");
    assert!(
        package
            .lines()
            .any(|line| line.trim() == format!(r#""version": "{version}","#)),
        "Synchronize the version in Cargo.toml and package.json"
    );
    for variable in [
        "LUMORA_RELEASE_REPOSITORY",
        "LUMORA_UPDATE_PUBLIC_KEY",
        "LUMORA_BUILD_COMMIT",
        "LUMORA_BUILD_DATE",
    ] {
        println!("cargo:rerun-if-env-changed={variable}");
    }
    tauri_build::build()
}
