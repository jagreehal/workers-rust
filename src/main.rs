//! Turns worker-build's Cloudflare output (build/) into one that also runs elsewhere (dist/).
use std::{
    env,
    error::Error,
    ffi::OsString,
    fs,
    path::Path,
    process::{Command, ExitCode},
};

type Result<T = ()> = std::result::Result<T, Box<dyn Error>>;

const USAGE: &str = "\
Runs worker-build, then writes dist/ for Node.js, Bun, Deno, AWS Lambda,
Vercel, Neon Functions and browsers.

Usage: workers-rust build [worker-build options]

Example: workers-rust build --release";

const RUNTIMES: [(&str, &str); 8] = [
    ("app.mjs", include_str!("../runtimes/app.mjs")),
    (
        "cloudflare-workers.mjs",
        include_str!("../runtimes/cloudflare-workers.mjs"),
    ),
    ("deno.mjs", include_str!("../runtimes/deno.mjs")),
    ("index.mjs", include_str!("../runtimes/index.mjs")),
    ("lambda.mjs", include_str!("../runtimes/lambda.mjs")),
    ("node.mjs", include_str!("../runtimes/node.mjs")),
    ("wasm.mjs", include_str!("../runtimes/wasm.mjs")),
    ("package.json", "{ \"type\": \"module\" }\n"),
];

fn main() -> ExitCode {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    let result = match args.split_first() {
        Some((command, options)) if command == "build" => build(options),
        _ => Err(USAGE.into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn build(options: &[OsString]) -> Result {
    check_version()?;
    // Absolute, so that worker-build writes here even when the options name a crate somewhere else.
    let build = env::current_dir()?.join("build");
    let status = Command::new("worker-build")
        .arg("--out-dir")
        .arg(&build)
        .args(options)
        .status()?;
    if !status.success() {
        return Err(format!("worker-build failed: {status}").into());
    }
    portable(&build, Path::new("dist"))
}

// This edits the code that worker-build generates, so it only knows the versions it was tested with.
fn check_version() -> Result {
    let install = "cargo install worker-build@0.10.0";
    let output = Command::new("worker-build")
        .arg("--version")
        .output()
        .map_err(|e| format!("cannot run worker-build ({e}). Install it with: {install}"))?;
    let version = String::from_utf8_lossy(&output.stdout);
    let version = version.trim();
    if !version.starts_with("0.10.") {
        return Err(format!(
            "worker-build {version} is not supported. Install a supported one with: {install}"
        )
        .into());
    }
    Ok(())
}

// Overwrites its own files in `dist` and leaves any others there alone.
fn portable(build: &Path, dist: &Path) -> Result {
    fs::create_dir_all(dist)?;
    for (name, source) in RUNTIMES {
        fs::write(dist.join(name), source)?;
    }
    fs::copy(build.join("index_bg.wasm"), dist.join("index_bg.wasm"))?;

    let js = fs::read_to_string(build.join("index_bg.js"))?;
    let js = replace(
        &js,
        r#"import source wasmModule from "./index_bg.wasm""#,
        r#"import wasmModule from "./wasm.mjs""#,
    )?;
    let js = replace(&js, "cloudflare:workers", "./cloudflare-workers.mjs")?;
    fs::write(dist.join("index_bg.js"), js)?;

    snippets(&build.join("snippets"), &dist.join("snippets"), "../")
}

fn snippets(from: &Path, to: &Path, up: &str) -> Result {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let from = entry.path();
        let to = to.join(entry.file_name());
        if from.is_dir() {
            snippets(&from, &to, &format!("{up}../"))?;
        } else if from.extension().is_some_and(|e| e == "js") {
            let js = fs::read_to_string(&from)?;
            let module = format!("{up}cloudflare-workers.mjs");
            fs::write(to, js.replace("cloudflare:workers", &module))?;
        } else {
            fs::copy(&from, to)?;
        }
    }
    Ok(())
}

fn replace(source: &str, from: &str, to: &str) -> Result<String> {
    if !source.contains(from) {
        return Err(format!(
            "worker-build's output has no `{from}`: this worker-build version or option is not supported"
        )
        .into());
    }
    Ok(source.replace(from, to))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_cloudflare_imports_and_rejects_unknown_output() {
        let root = env::temp_dir().join(format!("workers-rust-{}", std::process::id()));
        let (build, dist) = (root.join("build"), root.join("dist"));
        fs::create_dir_all(build.join("snippets/a")).unwrap();
        fs::create_dir_all(&dist).unwrap();
        fs::write(dist.join("mine.html"), "mine").unwrap();
        fs::write(build.join("index_bg.wasm"), "").unwrap();
        fs::write(
            build.join("snippets/a/inline0.js"),
            "import 'cloudflare:workers'",
        )
        .unwrap();

        let js = "import 'cloudflare:workers'\nimport source wasmModule from \"./index_bg.wasm\"";
        fs::write(build.join("index_bg.js"), js).unwrap();
        portable(&build, &dist).unwrap();
        let read = |name| fs::read_to_string(dist.join(name)).unwrap();
        assert_eq!(
            read("index_bg.js"),
            "import './cloudflare-workers.mjs'\nimport wasmModule from \"./wasm.mjs\""
        );
        assert_eq!(
            read("snippets/a/inline0.js"),
            "import '../../cloudflare-workers.mjs'"
        );
        assert_eq!(read("mine.html"), "mine");

        fs::write(build.join("index_bg.js"), "something else").unwrap();
        assert!(portable(&build, &dist).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
