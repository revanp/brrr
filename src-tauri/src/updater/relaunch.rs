use std::path::Path;
use std::process::Command;

// Tauri's macOS restart forces a new instance while the pinned app is still running.
// Keep paths in positional arguments so the shell never interprets the bundle name.
pub(crate) fn relaunch(pid: u32, opener: &str, bundle: &Path) -> Command {
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;

    let mut cmd = Command::new("/bin/sh");
    cmd.args([
        "-c",
        r#"while kill -0 "$1" 2>/dev/null; do /bin/sleep 0.1; done; exec "$2" "$3""#,
        "brrr-relaunch",
    ])
    .arg(pid.to_string())
    .arg(opener)
    .arg(bundle)
    .process_group(0)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{thread, time::Duration};

    #[test]
    fn reopens_only_the_original_bundle_after_exit() {
        let bundle = Path::new("/Applications/Brrr 'test' $HOME.app");
        let mut old = Command::new("/bin/sleep").arg("5").spawn().unwrap();
        let mut child = relaunch(old.id(), "/bin/echo", bundle)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        thread::sleep(Duration::from_millis(200));
        let early = child.try_wait().unwrap();
        old.kill().unwrap();
        old.wait().unwrap();
        assert!(early.is_none(), "relaunch ran before exit");
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, format!("{}\n", bundle.display()).as_bytes());
    }
}
