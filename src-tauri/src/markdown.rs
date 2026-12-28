#[derive(serde::Serialize)]
pub struct Selection {
    path: String,
    content: String,
}

#[cfg(windows)]
fn pick(owner: isize) -> Result<Option<Selection>, String> {
    use windows_sys::Win32::UI::Controls::Dialogs::*;

    let filter: Vec<u16> = "Markdown and text files\0*.md;*.markdown;*.txt\0\0"
        .encode_utf16()
        .collect();
    let mut buffer = vec![0u16; 32768];
    let mut dialog = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: owner as _,
        lpstrFilter: filter.as_ptr(),
        lpstrFile: buffer.as_mut_ptr(),
        nMaxFile: buffer.len() as u32,
        Flags: OFN_EXPLORER | OFN_NOCHANGEDIR | OFN_FILEMUSTEXIST | OFN_HIDEREADONLY,
        ..Default::default()
    };
    if unsafe { GetOpenFileNameW(&mut dialog) } == 0 {
        return match unsafe { CommDlgExtendedError() } {
            0 => Ok(None),
            code => Err(format!("Could not open file picker ({code}).")),
        };
    }
    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    let path = String::from_utf16(&buffer[..end]).map_err(|_| "Invalid file name.")?;
    let content = read(&path)?;
    Ok(Some(Selection { path, content }))
}

fn validate(path: &str) -> Result<(), String> {
    if !std::path::Path::new(path).is_absolute() {
        return Err("Expected an absolute path.".into());
    }
    let extension = std::path::Path::new(path)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "md" | "markdown" | "txt") {
        return Err("Unsupported file type. Choose a .md, .markdown or .txt file.".into());
    }
    Ok(())
}

fn read(path: &str) -> Result<String, String> {
    validate(path)?;
    use std::io::Read;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::share_mode(&mut options, 1);
    let mut content = String::new();
    options
        .open(path)
        .and_then(|mut file| file.read_to_string(&mut content))
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::InvalidData => "File is not valid UTF-8 text.".to_owned(),
            _ => format!("Could not read file: {e}"),
        })?;
    Ok(content)
}

#[tauri::command]
pub async fn markdown_read(window: tauri::WebviewWindow, path: String) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Only the workspace can read files.".into());
    }
    tauri::async_runtime::spawn_blocking(move || read(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn save(path: &str, base: &str, content: &str) -> Result<Option<String>, String> {
    use std::io::{Read, Seek, Write};
    use std::os::windows::fs::OpenOptionsExt;

    validate(path)?;
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(path)
        .map_err(|e| format!("Cannot open tracked file: {e}"))?;
    let mut disk = String::new();
    file.read_to_string(&mut disk)
        .map_err(|e| format!("Cannot read tracked file: {e}"))?;
    if disk != base {
        return Ok(Some(disk));
    }
    let mut replace = |text: &str| -> std::io::Result<()> {
        file.rewind()?;
        file.write_all(text.as_bytes())?;
        file.set_len(text.len() as u64)?;
        file.sync_all()
    };
    if let Err(error) = replace(content) {
        replace(&disk)
            .map_err(|rollback| format!("Save failed: {error}. Restore failed: {rollback}"))?;
        return Err(format!("Save failed: {error}"));
    }
    Ok(None)
}

#[tauri::command]
pub async fn markdown_save(
    window: tauri::WebviewWindow,
    path: String,
    base: String,
    content: String,
) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("Only the workspace can save files.".into());
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || save(&path, &base, &content))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    Err("File tracking requires Windows.".into())
}

#[tauri::command]
pub async fn markdown_pick(window: tauri::WebviewWindow) -> Result<Option<Selection>, String> {
    if window.label() != "main" {
        return Err("Only the workspace can select files.".into());
    }
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        tauri::async_runtime::spawn_blocking(move || pick(owner))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    Err("File tracking requires Windows.".into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn compare_and_save_preserves_external_changes() {
        let path = std::env::temp_dir().join(format!("lazy-conflict-{}.md", std::process::id()));
        let name = path.to_str().unwrap();
        fs::File::create_new(&path).unwrap();
        fs::write(&path, "external").unwrap();
        assert_eq!(
            save(name, "base", "draft").unwrap().as_deref(),
            Some("external")
        );
        assert_eq!(read(name).unwrap(), "external");
        let busy = fs::OpenOptions::new().write(true).open(&path).unwrap();
        assert!(save(name, "external", "draft").is_err());
        drop(busy);
        assert_eq!(read(name).unwrap(), "external");
        assert_eq!(save(name, "external", "é").unwrap(), None);
        assert_eq!(read(name).unwrap(), "é");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn missing_and_invalid_files_are_not_replaced() {
        let path = std::env::temp_dir().join(format!("lazy-invalid-{}.md", std::process::id()));
        let name = path.to_str().unwrap();
        assert!(!path.exists());
        assert!(save(name, "A", "B").is_err());
        assert!(!path.exists());
        fs::write(&path, [0xff]).unwrap();
        assert!(save(name, "A", "B").is_err());
        assert_eq!(fs::read(&path).unwrap(), [0xff]);
        fs::remove_file(path).unwrap();
    }
}
