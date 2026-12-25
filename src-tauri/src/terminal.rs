use portable_pty::{ChildKiller, CommandBuilder, MasterPty, native_pty_system};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
        mpsc,
    },
    thread,
};
use tauri::{
    State,
    ipc::{Channel, Response},
};

struct Shell {
    input: mpsc::SyncSender<String>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}
#[derive(Default)]
pub struct Sessions {
    next: AtomicU32,
    shells: Arc<Mutex<HashMap<u32, Shell>>>,
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[cfg(windows)]
fn system_shell(name: &str) -> Option<std::path::PathBuf> {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let file = match name {
        "powershell" | "default" => r"WindowsPowerShell\v1.0\powershell.exe",
        "cmd" => "cmd.exe",
        "wsl" => "wsl.exe",
        _ => return None,
    };
    Some(std::path::PathBuf::from(root).join("System32").join(file))
}

#[tauri::command]
pub fn term_shells() -> Vec<&'static str> {
    #[cfg(windows)]
    return ["powershell", "cmd", "wsl"]
        .into_iter()
        .filter(|name| system_shell(name).is_some_and(|path| path.is_file()))
        .collect();
    #[cfg(not(windows))]
    Vec::new()
}

fn command(shell: &str, executable: &str, directory: &str) -> Result<CommandBuilder, String> {
    let mut cmd = match shell {
        "custom" => {
            let path = std::path::Path::new(executable);
            if !path.is_absolute() || !path.is_file() {
                return Err("Choose an existing executable by absolute path".into());
            }
            CommandBuilder::new(path)
        }
        #[cfg(windows)]
        name => {
            let path = system_shell(name).ok_or("Unsupported shell")?;
            let mut cmd = CommandBuilder::new(path);
            match name {
                "powershell" | "default" => cmd.args(["-NoLogo", "-NoProfile"]),
                "wsl" => {
                    if !directory.is_empty() && !directory.starts_with('/') {
                        return Err("WSL needs an absolute Linux directory".into());
                    }
                    cmd.args(["--cd", if directory.is_empty() { "~" } else { directory }]);
                }
                _ => {}
            }
            cmd
        }
        #[cfg(not(windows))]
        "default" => CommandBuilder::new("/bin/sh"),
        #[cfg(not(windows))]
        _ => return Err("Unsupported shell".into()),
    };
    cmd.env("TERM", "xterm-256color");
    if shell != "wsl" && !directory.is_empty() {
        let path = std::path::Path::new(directory);
        if !path.is_absolute() || !path.is_dir() {
            return Err("Choose an existing working directory by absolute path".into());
        }
        cmd.cwd(path);
    } else if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
    {
        cmd.cwd(home);
    }
    Ok(cmd)
}
impl Sessions {
    fn start(
        &self,
        dimensions: PtySize,
        command: CommandBuilder,
        output: impl Fn(Vec<u8>) -> bool + Send + 'static,
    ) -> Result<u32, String> {
        let mut shells = self.shells.lock().map_err(error)?;
        if shells.len() >= 12 {
            return Err("Close a terminal before starting another (limit: 12)".into());
        }
        let pair = native_pty_system().openpty(dimensions).map_err(error)?;
        let mut reader = pair.master.try_clone_reader().map_err(error)?;
        let mut writer = pair.master.take_writer().map_err(error)?;
        let mut child = pair.slave.spawn_command(command).map_err(error)?;
        drop(pair.slave);
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (input, rx) = mpsc::sync_channel::<String>(256);
        shells.insert(
            id,
            Shell {
                master: pair.master,
                input,
                killer: child.clone_killer(),
            },
        );
        drop(shells);
        thread::spawn(move || {
            for text in rx {
                if writer
                    .write_all(text.as_bytes())
                    .and_then(|_| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
        });
        let weak = Arc::downgrade(&self.shells);
        thread::spawn(move || {
            let _ = child.wait();
            if let Some(map) = weak.upgrade() {
                let finished = map.lock().unwrap().remove(&id);
                drop(finished);
            }
        });
        let weak = Arc::downgrade(&self.shells);
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if !output(buf[..n].to_vec()) {
                            break;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            drop(reader);
            if let Some(map) = weak.upgrade() {
                let ended = map.lock().unwrap().remove(&id);
                if let Some(mut shell) = ended {
                    let _ = shell.killer.kill();
                }
            }
            output(Vec::new());
        });
        Ok(id)
    }
    fn write(&self, id: u32, data: String) -> Result<(), String> {
        if data.len() > 65536 {
            return Err("Terminal input exceeds 64 KiB".into());
        }
        self.shells
            .lock()
            .map_err(error)?
            .get(&id)
            .ok_or("Session ended")?
            .input
            .try_send(data)
            .map_err(error)
    }
    fn resize(&self, id: u32, dimensions: PtySize) -> Result<(), String> {
        self.shells
            .lock()
            .map_err(error)?
            .get(&id)
            .ok_or("Session ended")?
            .master
            .resize(dimensions)
            .map_err(error)
    }
    fn stop(&self, id: u32) {
        let removed = self.shells.lock().unwrap().remove(&id);
        if let Some(mut shell) = removed {
            let _ = shell.killer.kill();
        }
    }
    pub fn shutdown(&self) {
        let shells = std::mem::take(&mut *self.shells.lock().unwrap());
        for mut shell in shells.into_values() {
            let _ = shell.killer.kill();
        }
    }
}
#[derive(serde::Deserialize)]
pub struct Launch {
    shell: String,
    executable: String,
    directory: String,
    args: Vec<String>,
}
impl Launch {
    fn build(self) -> Result<CommandBuilder, String> {
        if self.args.iter().any(|arg| arg.contains('\0')) {
            return Err("Terminal arguments cannot contain NUL characters".into());
        }
        let mut cmd = command(&self.shell, &self.executable, &self.directory)?;
        cmd.args(self.args);
        Ok(cmd)
    }
}
#[tauri::command]
pub fn term_start(
    state: State<'_, Sessions>,
    cols: u16,
    rows: u16,
    launch: Launch,
    output: Channel<Response>,
) -> Result<u32, String> {
    let cmd = launch.build()?;
    state.start(size(cols, rows)?, cmd, move |bytes| {
        output.send(Response::new(bytes)).is_ok()
    })
}
#[tauri::command]
pub fn term_input(state: State<'_, Sessions>, id: u32, data: String) -> Result<(), String> {
    state.write(id, data)
}
#[tauri::command]
pub fn term_resize(
    state: State<'_, Sessions>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.resize(id, size(cols, rows)?)
}
#[tauri::command]
pub fn term_stop(state: State<'_, Sessions>, id: u32) {
    state.stop(id)
}
use portable_pty::PtySize;
fn size(cols: u16, rows: u16) -> Result<PtySize, String> {
    if !(2..=1000).contains(&cols) || !(1..=500).contains(&rows) {
        return Err("Terminal dimensions out of range".into());
    }
    Ok(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launch_paths_are_literal_and_validated() {
        assert!(command("unknown", "", "").is_err());
        assert!(command("custom", "relative", "").is_err());
        assert!(command("default", "", "relative").is_err());
        let exe = std::env::current_exe().unwrap();
        let dir = exe.parent().unwrap();
        let cmd = command("custom", exe.to_str().unwrap(), dir.to_str().unwrap()).unwrap();
        assert_eq!(cmd.get_argv(), &[exe.clone().into_os_string()]);
        assert_eq!(cmd.get_cwd().unwrap().as_os_str(), dir.as_os_str());
    }
    #[cfg(windows)]
    #[test]
    fn windows_shells() {
        assert_eq!(
            command("cmd", "", "").unwrap().get_argv()[0],
            system_shell("cmd").unwrap()
        );
        let cmd = command("wsl", "", "/home/my project").unwrap();
        assert_eq!(&cmd.get_argv()[1..], ["--cd", "/home/my project"]);
        assert!(command("wsl", "", "relative").is_err());
    }
    #[test]
    fn profile_arguments_preserve_boundaries() {
        let launch: Launch = serde_json::from_value(serde_json::json!({
            "shell": "default", "executable": "", "directory": "",
            "args": ["--project", "my project", "a&b"]
        }))
        .unwrap();
        let cmd = launch.build().unwrap();
        let argv = cmd.get_argv();
        assert_eq!(&argv[argv.len() - 3..], ["--project", "my project", "a&b"]);
    }
    #[test]
    #[ignore = "requires an explicitly supplied local CLI and expected output"]
    fn profile_smoke() {
        let launch: Launch =
            serde_json::from_str(&std::env::var("LAZY_TEST_PROFILE").unwrap()).unwrap();
        let expected = std::env::var("LAZY_TEST_EXPECT").unwrap();
        let sessions = Sessions::default();
        let (tx, rx) = mpsc::channel();
        let id = sessions
            .start(
                size(120, 30).unwrap(),
                launch.build().unwrap(),
                move |data| tx.send(data).is_ok(),
            )
            .unwrap();
        let mut output = String::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while let Ok(bytes) =
            rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
        {
            if bytes.is_empty() || std::time::Instant::now() >= deadline {
                break;
            }
            output.push_str(&String::from_utf8_lossy(&bytes));
            if output.ends_with("\x1b[6n") {
                let _ = sessions.write(id, "\x1b[1;1R".into());
            }
            if output.contains(&expected) {
                break;
            }
        }
        sessions.stop(id);
        assert!(output.contains(&expected), "{output:?}");
    }
    #[test]
    fn round_trip() {
        let sessions = Sessions::default();
        let (tx, rx) = std::sync::mpsc::channel();
        let id = sessions
            .start(
                size(90, 30).unwrap(),
                command("default", "", "").unwrap(),
                move |data| tx.send(data).is_ok(),
            )
            .unwrap();
        sessions.resize(id, size(92, 28).unwrap()).unwrap();
        sessions.write(id, "echo 812739\r".into()).unwrap();
        let mut output = String::new();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(12);
        while !output.contains("812739") && std::time::Instant::now() < deadline {
            let chunk = rx
                .recv_timeout(std::time::Duration::from_secs(8))
                .expect("PTY output");
            if chunk.is_empty() {
                break;
            }
            output.push_str(&String::from_utf8_lossy(&chunk));
            if output.ends_with("\x1b[6n") {
                sessions.write(id, "\x1b[1;1R".into()).unwrap();
            }
        }
        sessions.stop(id);
        assert!(output.contains("812739"));
        assert!(sessions.write(id, "x".into()).is_err());
    }
    #[test]
    fn terminal_dimensions_are_bounded() {
        assert!(size(0, 25).is_err());
        assert!(size(80, 0).is_err());
        assert!(size(5000, 40).is_err());
        assert_eq!(size(80, 25).unwrap().cols, 80);
    }
}
