//! `zun-node-run` — a `node`-shaped launcher, so that a Node test which runs
//! `process.execPath` as a child works against the Zun engine.
//!
//! # The problem
//!
//! Most of Node's `child_process` tests re-run **themselves**:
//!
//! ```js
//! cp.spawnSync(process.execPath, [__filename, 'child']);
//! cp.exec(`"${process.execPath}" -p "'a'.repeat(1024)"`);
//! ```
//!
//! `process.execPath` is the `zun` binary, and `zun run` accepts a Zun
//! TypeScript program, not a raw CommonJS file (the engine has no `require`:
//! <https://github.com/UrubuCode/zun/issues/4>), and has no `-e`/`-p`.
//!
//! # The decision
//!
//! `process.execPath` is **this launcher** whenever the test harness asks for
//! it (the `ZUN_NODE_SHIM` variable, set by `tools/run_node_tests.sh`; without
//! it `execPath` stays the `zun` binary, which is the honest answer outside a
//! test run). The launcher speaks Node's command line and does what the harness
//! does for a test: it puts the script (or the `-e` / `-p` text) through
//! `tools/bundle_node_test.sh` and runs the bundle with `zun run --ext`.
//!
//! ```text
//! zun-node-run [node flags] <script.js> [args...]
//! zun-node-run [node flags] -e <code> [args...]
//! zun-node-run [node flags] -p <expression> [args...]
//! ```
//!
//! It is configured by three variables the runner exports (and the TypeScript
//! layer re-adds when a test replaces the child's environment):
//!
//! - `ZUN_NODE_ZUN`      the `zun` binary,
//! - `ZUN_NODE_EXT`      the extension library (also read by the bundler),
//! - `ZUN_NODE_BUNDLER`  `tools/bundle_node_test.sh`,
//! - `ZUN_NODE_BASH`     the `bash` that runs it (optional; `PATH` otherwise —
//!   on Windows `PATH` may name WSL's `bash.exe` before Git's).
//!
//! The bundle is cached by the script's path and content, so a test that
//! spawns itself several times pays for one bundling. `process.argv[1]` in the
//! child is the bundle (not the original file); `__filename` and `__dirname`
//! are the original's, because the bundler embeds them.
//!
//! `zun-node-run --test [flags] [files...]` is Node's test-runner CLI: the
//! launcher writes a two-line script that hands the `--test-*` flags and the
//! files (none: Node's default discovery from the working directory) to
//! `node:test`'s `run()` (src/test/run.ts' `__ntCli`), and runs that script as
//! above.
//!
//! Every Node flag the launcher sees before the script reaches the child as
//! its `process.execArgv`, through `ZUN_NODE_EXEC_ARGV` (`"A"` then the flags,
//! `U+001F`-separated: the `ZUN_NODE_ARGV` convention).
//!
//! What this is **not**: a Node. Node flags other than `-e`/`-p`/`--test` are
//! accepted and passed on as `execArgv`, but otherwise ignored; there is no REPL
//! and no stdin script, and `--require`/`--import` preloads are skipped. It
//! exists for the harness; it is a development tool.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

/// Flags that take a separate value, which must not be mistaken for the script.
const VALUE_FLAGS: &[&str] = &[
    "-r",
    "--require",
    "--import",
    "--input-type",
    "-C",
    "--conditions",
    "--max-old-space-size",
    "--stack-size",
    "--title",
    "--test-reporter",
    "--test-reporter-destination",
    "--test-name-pattern",
    "--test-skip-pattern",
    "--test-concurrency",
    "--test-timeout",
    "--test-shard",
    "--test-isolation",
    "--test-coverage-include",
    "--test-coverage-exclude",
    "--experimental-config-file",
];

/// The Node flags before the script: every flag in `--test` mode, where the
/// positional arguments are test files rather than a script.
fn exec_flags(args: &[String]) -> Vec<String> {
    let test_mode = args.iter().any(|a| a == "--test");
    let mut out = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        if arg == "--" || matches!(arg, "-e" | "--eval" | "-p" | "--print" | "-pe" | "-ep") {
            break;
        }
        if VALUE_FLAGS.contains(&arg) {
            out.push(arg.to_owned());
            if let Some(value) = args.get(index + 1) {
                out.push(value.clone());
            }
            index += 2;
        } else if arg.starts_with('-') && arg != "-" {
            out.push(arg.to_owned());
            index += 1;
        } else if test_mode {
            index += 1;
        } else {
            break;
        }
    }
    out
}

/// Whether `--test-isolation=none` (either spelling) is among the flags.
fn isolation_none(flags: &[String]) -> bool {
    flags.iter().any(|f| f == "--test-isolation=none")
        || flags.windows(2).any(|w| w[0] == "--test-isolation" && w[1] == "none")
}

/// Node's default `--test` file patterns, from the working directory:
/// `**/*.test.{c,m,}js`, `**/*-test.*`, `**/*_test.*`, `**/test-*.*`,
/// `**/test.*` and anything under a `test` directory, minus `node_modules`.
fn discover_tests() -> Vec<String> {
    fn is_js(name: &str) -> bool {
        name.ends_with(".js") || name.ends_with(".cjs") || name.ends_with(".mjs")
    }
    fn matches(name: &str, in_test_dir: bool) -> bool {
        if !is_js(name) {
            return false;
        }
        if in_test_dir {
            return true;
        }
        let stem = name.rsplit_once('.').map(|(s, _)| s).unwrap_or(name);
        stem == "test"
            || stem.ends_with(".test")
            || stem.ends_with("-test")
            || stem.ends_with("_test")
            || stem.starts_with("test-")
    }
    fn walk(dir: &Path, relative: &Path, in_test_dir: bool, out: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut names: Vec<_> = entries.flatten().collect();
        names.sort_by_key(|e| e.file_name());
        for entry in names {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "node_modules" || name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            let rel = relative.join(&name);
            if path.is_dir() {
                walk(&path, &rel, in_test_dir || name == "test", out);
            } else if matches(&name, in_test_dir) {
                out.push(rel.to_string_lossy().into_owned());
            }
        }
    }
    let mut out = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        walk(&cwd, Path::new(""), false, &mut out);
    }
    out.sort();
    out
}

/// `value` as a JavaScript string literal.
fn js_string(value: &str) -> String {
    let mut out = String::from("\"");
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn fail(message: &str) -> ExitCode {
    eprintln!("zun-node-run: {message}");
    ExitCode::from(1)
}

fn variable(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

enum Source {
    File(PathBuf),
    /// `-e` (`false`) or `-p` (`true`): the program text and whether to print it.
    Text(String, bool),
    /// `--test [files...]`: the test-runner CLI over these files.
    Test(Vec<String>),
}

/// Split Node's command line into the program and the arguments it receives.
/// `node --test` takes glob patterns as well as paths. A pattern whose last
/// component has a `*` is expanded here (sorted, files only); anything more
/// elaborate is passed through and reported as not found.
fn expand_test_globs(files: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for file in files {
        let path = Path::new(&file);
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let parent_has_glob = path.parent().map(|p| p.to_string_lossy().contains('*')).unwrap_or(false);
        if !name.contains('*') || parent_has_glob {
            out.push(file);
            continue;
        }
        let dir = match path.parent() {
            Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
            _ => PathBuf::from("."),
        };
        let parts: Vec<&str> = name.split('*').collect();
        let mut matched: Vec<String> = Vec::new();
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if !entry.path().is_file() {
                    continue;
                }
                let candidate = entry.file_name().to_string_lossy().into_owned();
                if glob_matches(&parts, &candidate) {
                    matched.push(dir.join(&candidate).to_string_lossy().into_owned());
                }
            }
        }
        if matched.is_empty() {
            out.push(file);
        } else {
            matched.sort();
            out.extend(matched);
        }
    }
    out
}

fn glob_matches(parts: &[&str], candidate: &str) -> bool {
    let (first, last) = (parts[0], parts[parts.len() - 1]);
    if !candidate.starts_with(first) || candidate.len() < first.len() + last.len() || !candidate.ends_with(last) {
        return false;
    }
    let mut rest = &candidate[first.len()..candidate.len() - last.len()];
    for part in &parts[1..parts.len() - 1] {
        match rest.find(part) {
            Some(at) => rest = &rest[at + part.len()..],
            None => return false,
        }
    }
    true
}

fn parse(args: &[String]) -> Option<(Source, Vec<String>)> {
    if args.iter().any(|a| a == "--test") {
        let mut files = Vec::new();
        let mut index = 0;
        while index < args.len() {
            let arg = args[index].as_str();
            if arg == "--" {
                files.extend(args[index + 1..].iter().cloned());
                break;
            }
            if VALUE_FLAGS.contains(&arg) {
                index += 2;
                continue;
            }
            if !(arg.starts_with('-') && arg != "-") {
                files.push(arg.to_owned());
            }
            index += 1;
        }
        return Some((Source::Test(expand_test_globs(files)), Vec::new()));
    }
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        match arg {
            "-e" | "--eval" | "-p" | "--print" | "-pe" | "-ep" => {
                let text = args.get(index + 1)?.clone();
                let print = matches!(arg, "-p" | "--print" | "-pe" | "-ep");
                return Some((Source::Text(text, print), args[index + 2..].to_vec()));
            }
            "--" => {
                let script = args.get(index + 1)?;
                return Some((Source::File(PathBuf::from(script)), args[index + 2..].to_vec()));
            }
            _ if VALUE_FLAGS.contains(&arg) => index += 2,
            _ if arg.starts_with('-') && arg != "-" => index += 1,
            _ => return Some((Source::File(PathBuf::from(arg)), args[index + 1..].to_vec())),
        }
    }
    None
}

/// The most recent modification time (in nanoseconds since the epoch) of any
/// file under `directory`.
fn newest_modification(directory: &Path) -> u128 {
    let mut newest = 0u128;
    let Ok(entries) = std::fs::read_dir(directory) else { return 0 };
    for entry in entries.flatten() {
        let path = entry.path();
        let stamp = if path.is_dir() {
            newest_modification(&path)
        } else {
            entry
                .metadata()
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or(0)
        };
        newest = newest.max(stamp);
    }
    newest
}

/// `-p` prints the completion value of the script, which is the value of its
/// last statement. Wrapping the whole text in `console.log(...)` only works for
/// a single expression, so the text is split at its last top-level `;` (one
/// outside strings, template literals and brackets) that is followed by more
/// code: `const a = require('assert'); a.ok(1)` prints `a.ok(1)`.
fn split_last_statement(text: &str) -> (String, String) {
    let bytes = text.as_bytes();
    let mut depth: i32 = 0;
    let mut quote: Option<u8> = None;
    let mut escaped = false;
    let mut split: Option<usize> = None;
    for (index, &byte) in bytes.iter().enumerate() {
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == q {
                quote = None;
            }
            continue;
        }
        match byte {
            b'\'' | b'"' | b'`' => quote = Some(byte),
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b';' if depth == 0 => {
                if !text[index + 1..].trim().is_empty() {
                    split = Some(index);
                }
            }
            _ => {}
        }
    }
    let (head, last) = match split {
        Some(index) => (&text[..=index], &text[index + 1..]),
        None => ("", text),
    };
    (head.to_string(), last.trim_end().trim_end_matches(';').to_string())
}

fn cache_dir() -> PathBuf {
    std::env::temp_dir().join("zun-node-run-cache")
}

/// Bundle `source` (a CommonJS file) and answer the path of the `.ts` bundle.
fn bundle(bundler: &str, source: &Path) -> Result<PathBuf, String> {
    // `absolute`, not `canonicalize`: on Windows the latter yields a `\?\`
    // verbatim path, which the bundler (a POSIX shell script) cannot use.
    let mut absolute = std::path::absolute(source)
        .map_err(|err| format!("cannot resolve {}: {err}", source.display()))?;
    // Node resolves a main module without its extension
    // (`fork(fixtures.path('child-process-spawn-node'))`).
    if !absolute.is_file() {
        let with_js = PathBuf::from(format!("{}.js", absolute.display()));
        if with_js.is_file() {
            absolute = with_js;
        }
    }
    let bytes = std::fs::read(&absolute).map_err(|err| format!("cannot read script: {err}"))?;
    let mut hasher = DefaultHasher::new();
    absolute.hash(&mut hasher);
    bytes.hash(&mut hasher);
    // A bundle is also a function of the library it inlines: without this a
    // cached bundle outlives an edit to `src/` and silently runs the old code.
    if let Some(root) = Path::new(bundler).parent().and_then(Path::parent) {
        newest_modification(&root.join("src")).hash(&mut hasher);
        newest_modification(&root.join("tools")).hash(&mut hasher);
    }
    // A forked child's bundle also carries `child_process` (see the
    // `ZUN_NODE_IPC` rule in tools/bundle_node_test.sh), so it is a different
    // bundle of the same script.
    variable("ZUN_NODE_IPC").is_some().hash(&mut hasher);
    variable("ZUN_NODE_WORKER").is_some().hash(&mut hasher);
    variable("ZUN_NODE_TEST_FS").is_some().hash(&mut hasher);
    let key = hasher.finish();

    let directory = cache_dir();
    std::fs::create_dir_all(&directory).map_err(|err| format!("cache directory: {err}"))?;
    let output = directory.join(format!("{key:016x}.ts"));
    if output.is_file() {
        return Ok(output);
    }

    // One bundler per script at a time. A test that starts ten workers from
    // the same `eval` text at once would otherwise run ten bundlers side by
    // side, each taking seconds; the first to create the lock bundles and the
    // others wait for its output. A lock older than the bundler can plausibly
    // take is abandoned (its owner was killed), and so is waiting itself.
    let lock = directory.join(format!("{key:016x}.lock"));
    let mut owned = false;
    let started = std::time::Instant::now();
    loop {
        if output.is_file() {
            return Ok(output);
        }
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&lock) {
            Ok(_) => {
                owned = true;
                break;
            }
            Err(_) => {
                let stale = std::fs::metadata(&lock)
                    .and_then(|meta| meta.modified())
                    .ok()
                    .and_then(|time| time.elapsed().ok())
                    .is_some_and(|age| age.as_secs() > 600);
                if stale {
                    let _ = std::fs::remove_file(&lock);
                    continue;
                }
                if started.elapsed().as_secs() > 600 {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        }
    }
    let result = bundle_into(bundler, &absolute, &directory, key, &output);
    if owned {
        let _ = std::fs::remove_file(&lock);
    }
    result
}

/// Run the bundler for `absolute` into `output` (see [`bundle`]).
fn bundle_into(
    bundler: &str,
    absolute: &Path,
    directory: &Path,
    key: u64,
    output: &Path,
) -> Result<PathBuf, String> {
    if output.is_file() {
        return Ok(output.to_path_buf());
    }
    // Bundle to a private name and rename, so two children racing on the same
    // script never see a half-written file.
    let partial = directory.join(format!("{key:016x}.{}.partial", std::process::id()));
    let bash = variable("ZUN_NODE_BASH").unwrap_or_else(|| "bash".to_owned());
    let status = Command::new(&bash)
        .arg(bundler)
        .arg(&absolute)
        .arg(&partial)
        // The child's stdin belongs to the script, never to the bundler: a
        // tool in the pipeline that reads stdin would swallow what the parent
        // writes before the script starts.
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .status()
        .map_err(|err| format!("cannot run bash {bundler}: {err}"))?;
    if !status.success() {
        return Err(format!("the bundler failed for {}", absolute.display()));
    }
    std::fs::rename(&partial, &output).or_else(|_| {
        // Lost a race with a sibling that finished first: its file is as good.
        if output.is_file() {
            let _ = std::fs::remove_file(&partial);
            Ok(())
        } else {
            Err(())
        }
    })
    .map_err(|()| "cannot publish the bundle".to_owned())?;
    Ok(output.to_path_buf())
}

/// Put this launcher, and so every process it starts (the bundler's `bash`,
/// the `zun` that runs the script), in a job that is killed when the launcher's
/// last handle to it closes — that is, when the launcher dies.
///
/// A test that kills or times out `process.execPath` kills *this* process;
/// Node's child has no descendants, but this one does, and on Windows they
/// survive it, keep the parent's pipes open and make a `spawnSync` timeout wait
/// for the whole script (`test-child-process-spawnsync-timeout.js`). Breakaway
/// stays allowed, so a `detached` spawn (src/child_process/spawn.rs) still
/// outlives it, as Node's does. Any failure leaves the launcher as it was.
#[cfg(windows)]
fn contain_descendants() {
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: plain Win32 calls on a job handle this function owns; the info
    // struct is zero-initialised as the API allows, and its size is passed.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        let set = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if set == 0 {
            return;
        }
        // The handle is deliberately leaked: it closes when this process ends.
        AssignProcessToJobObject(job, GetCurrentProcess());
    }
}

#[cfg(not(windows))]
fn contain_descendants() {}

fn main() -> ExitCode {
    contain_descendants();
    // A guard against runaway re-execution: a script that decides it is "the
    // parent" in every generation would otherwise fork-bomb the machine.
    let depth: u32 = variable("ZUN_NODE_DEPTH").and_then(|d| d.parse().ok()).unwrap_or(0);
    if depth >= 8 {
        return fail("re-execution depth limit (8) reached");
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (Some(zun), Some(bundler)) = (variable("ZUN_NODE_ZUN"), variable("ZUN_NODE_BUNDLER")) else {
        return fail("ZUN_NODE_ZUN and ZUN_NODE_BUNDLER must be set (see tools/run_node_tests.sh)");
    };
    let Some((source, rest)) = parse(&args) else {
        return fail("no script given (only a script file, -e and -p are supported)");
    };

    // `-e`/`-p` text becomes a file of its own so the bundler can take it.
    let flags = exec_flags(&args);
    let is_eval = matches!(source, Source::Text(..) | Source::Test(..));
    let mut cli_env: Vec<(String, String)> = Vec::new();
    // `process.config.variables.node_use_amaro` is unset: like a Node built
    // `--without-amaro`, the test runner refuses the TypeScript flags.
    if matches!(source, Source::Test(..))
        && flags.iter().any(|f| f == "--experimental-strip-types" || f == "--experimental-transform-types")
    {
        eprintln!("Error [ERR_NO_TYPESCRIPT]: Node.js is not compiled with TypeScript support");
        return ExitCode::from(1);
    }
    let script = match source {
        Source::File(path) => path,
        Source::Test(files) if isolation_none(&flags) => {
            // `--test-isolation=none`: every file runs in this one process, as
            // Node does it, so the files are concatenated -- each in a
            // function of its own, which is the scope CommonJS gives it -- and
            // the result runs as an ordinary script whose `node:test` root
            // reports them all.
            // A file that declares no test at all is reported as one passing
            // test named after the file, which is what Node prints for it
            // (`__ntFileMark`/`__ntFileDone`, src/test/test.ts).
            let list = if files.is_empty() { discover_tests() } else { files };
            let quoted_flags: Vec<String> = flags.iter().map(|f| js_string(f)).collect();
            let quoted_files: Vec<String> = list.iter().map(|f| js_string(f)).collect();
            let mut text = format!(
                "require('node:test');\n__ntCliDebug([{}], [{}]);\n",
                quoted_flags.join(", "),
                quoted_files.join(", ")
            );
            for (index, file) in list.iter().enumerate() {
                let Ok(source) = std::fs::read_to_string(file) else {
                    let shown = std::path::absolute(file).unwrap_or_else(|_| PathBuf::from(file));
                    eprintln!("Could not find '{}'", shown.display());
                    return ExitCode::from(1);
                };
                text.push_str(&format!("const __zunFileMark{index} = __ntFileMark();\ntry {{\n(function () {{\n"));
                text.push_str(&source);
                text.push_str(&format!(
                    "\n}})();\n}} catch (__zunFileError{index}) {{\n__ntFileFail({name}, __zunFileError{index});\n}}\n__ntFileDone({name}, __zunFileMark{index});\n",
                    name = js_string(file)
                ));
            }
            let mut hasher = DefaultHasher::new();
            text.hash(&mut hasher);
            let directory = cache_dir();
            if std::fs::create_dir_all(&directory).is_err() {
                return fail("cannot create the cache directory");
            }
            // An `.mjs` member makes the whole program one, so the bundler
            // lowers its `import` lines.
            let extension = if list.iter().any(|f| f.ends_with(".mjs")) { "mjs" } else { "js" };
            let file = directory.join(format!("test-none-{:016x}.{extension}", hasher.finish()));
            if std::fs::write(&file, text).is_err() {
                return fail("cannot write the test-runner script");
            }
            file
        }
        Source::Test(files) => {
            // The flags and files travel in the environment rather than in
            // the script, so every `--test` invocation shares one bundle. They
            // are JSON arrays: `process.env` splits its own records on U+001F.
            let json = |list: &[String]| format!("[{}]", list.iter().map(|v| js_string(v)).collect::<Vec<_>>().join(","));
            cli_env.push(("ZUN_NODE_TEST_FLAGS".to_owned(), json(&flags)));
            cli_env.push(("ZUN_NODE_TEST_FILES".to_owned(), json(&files)));
            let text = "const { run } = require('node:test');\n\
                        __ntCli(run, __ntCliEnvList('ZUN_NODE_TEST_FLAGS'), __ntCliEnvList('ZUN_NODE_TEST_FILES'));\n"
                .to_owned();
            let directory = cache_dir();
            if std::fs::create_dir_all(&directory).is_err() {
                return fail("cannot create the cache directory");
            }
            let file = directory.join("test-cli.js");
            if std::fs::write(&file, text).is_err() {
                return fail("cannot write the test-runner script");
            }
            file
        }
        Source::Text(text, print) => {
            let mut hasher = DefaultHasher::new();
            text.hash(&mut hasher);
            print.hash(&mut hasher);
            let directory = cache_dir();
            if std::fs::create_dir_all(&directory).is_err() {
                return fail("cannot create the cache directory");
            }
            let file = directory.join(format!("eval-{:016x}.js", hasher.finish()));
            let body = if print {
                let (head, last) = split_last_statement(&text);
                format!("{head}\nconsole.log(\n{last}\n);\n")
            } else {
                format!("{text}\n")
            };
            if std::fs::write(&file, body).is_err() {
                return fail("cannot write the eval script");
            }
            file
        }
    };

    // A file `--test-reporter-destination` is written by `node:test` through
    // `fs`, which the bundler then appends (the `ZUN_NODE_TEST_FS` rule in
    // tools/bundle_node_test.sh).
    if flags.iter().any(|flag| flag.starts_with("--test-reporter-destination")) {
        std::env::set_var("ZUN_NODE_TEST_FS", "1");
    }
    // A main module that does not exist is Node's MODULE_NOT_FOUND, printed
    // the way Node prints an uncaught loader error, with exit code 1
    // (`test-module-main-fail.js`, `test-module-main-preserve-symlinks-fail.js`).
    let missing = !script.is_file() && !PathBuf::from(format!("{}.js", script.display())).is_file();
    if missing {
        let shown = std::path::absolute(&script).unwrap_or_else(|_| script.clone());
        eprintln!(
            "node:internal/modules/cjs/loader:1386\n  throw err;\n  ^\n\n\
             Error: Cannot find module '{}'\n    at Module._resolveFilename (node:internal/modules/cjs/loader:1383:15) {{\n  \
             code: 'MODULE_NOT_FOUND',\n  requireStack: []\n}}\n",
            shown.display()
        );
        return ExitCode::from(1);
    }

    let bundled = match bundle(&bundler, &script) {
        Ok(path) => path,
        Err(message) => return fail(&message),
    };

    let mut command = Command::new(&zun);
    command.arg("run");
    if let Some(ext) = variable("ZUN_NODE_EXT") {
        command.arg("--ext").arg(ext);
    }
    // The `zun` CLI takes no script arguments, so the child's `process.argv`
    // tail travels in `ZUN_NODE_ARGV` (read by `src/process/process.ts`): the
    // original script path for a file, then the arguments.
    let mut tail: Vec<String> = Vec::new();
    if !is_eval {
        let original = std::path::absolute(&script).unwrap_or_else(|_| script.clone());
        tail.push(original.to_string_lossy().into_owned());
    }
    tail.extend(rest.iter().cloned());
    command.env("ZUN_NODE_ARGV", format!("A{}", tail.join("\u{1f}")));
    command.env("ZUN_NODE_DEPTH", (depth + 1).to_string());
    command.env("ZUN_NODE_EXEC_ARGV", format!("A{}", flags.join("\u{1f}")));
    for (name, value) in &cli_env {
        command.env(name, value);
    }
    command.arg(&bundled);
    match hand_over(command) {
        Ok(code) => code,
        Err(err) => fail(&format!("cannot run {zun}: {err}")),
    }
}

/// Become the program: whoever started this launcher kills, signals and waits
/// for the program itself. As a child it would outlive a killed launcher, and a
/// script in an endless loop would then run for ever.
#[cfg(unix)]
fn hand_over(mut command: Command) -> std::io::Result<ExitCode> {
    use std::os::unix::process::CommandExt;
    Err(command.exec())
}

/// Windows cannot replace a process; there the program is a child, which the
/// kill-on-close job of this launcher ends with it.
#[cfg(windows)]
fn hand_over(mut command: Command) -> std::io::Result<ExitCode> {
    let status = command.status()?;
    Ok(ExitCode::from((status.code().unwrap_or(1) & 0xff) as u8))
}
