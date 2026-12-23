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
fn command() -> CommandBuilder {
    #[cfg(windows)]
    let mut cmd = {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut ps = CommandBuilder::new(
            std::path::PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
        );
        ps.args(["-NoLogo", "-NoProfile"]);
        ps
    };
    #[cfg(not(windows))]
    let mut cmd = CommandBuilder::new("/bin/sh");
    cmd.env("TERM", "xterm-256color");
    if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        cmd.cwd(home);
    }
    cmd
}
impl Sessions {
    fn start(
        &self,
        dimensions: PtySize,
        output: impl Fn(Vec<u8>) -> bool + Send + 'static,
    ) -> Result<u32, String> {
        let mut shells = self.shells.lock().map_err(error)?;
        if shells.len() >= 12 {
            return Err("Close a terminal before starting another (limit: 12)".into());
        }
        let pair = native_pty_system().openpty(dimensions).map_err(error)?;
        let mut reader = pair.master.try_clone_reader().map_err(error)?;
        let mut writer = pair.master.take_writer().map_err(error)?;
        let mut child = pair.slave.spawn_command(command()).map_err(error)?;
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
#[tauri::command]
pub fn term_start(
    state: State<'_, Sessions>,
    cols: u16,
    rows: u16,
    output: Channel<Response>,
) -> Result<u32, String> {
    state.start(size(cols, rows)?, move |bytes| {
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
    fn round_trip() {
        let sessions = Sessions::default();
        let (tx, rx) = std::sync::mpsc::channel();
        let id = sessions
            .start(size(90, 30).unwrap(), move |data| tx.send(data).is_ok())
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
