//! Tray controls and global shortcut presets.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use tauri::menu::{CheckMenuItem, MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const SHORTCUTS_EVENT: &str = "shortcuts";
pub const SHORTCUT_ERROR_EVENT: &str = "shortcuts-error";
pub const STATUS_PREFIX: &str = "Shortcuts: ";
const TRAY_ONLY: &str = "Tray only";
const CONFIG_FILE: &str = "shortcuts.conf";

const TRAY_ID: &str = "lazy-desktop-tray";
const ID_RECOVER: &str = "recover";
const ID_INTERACT: &str = "interact";
const ID_VISIBILITY: &str = "visibility";
const ID_EDIT: &str = "edit";
const ID_QUIT: &str = "quit";
const ID_STATUS: &str = "shortcut-status";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Preset {
    CtrlShiftF9,
    CtrlAltF9,
    CtrlShiftF7,
}

impl Preset {
    pub const ALL: [Preset; 3] = [Self::CtrlShiftF9, Self::CtrlAltF9, Self::CtrlShiftF7];
    pub const DEFAULT: Preset = Self::CtrlShiftF9;

    pub const fn id(self) -> &'static str {
        match self {
            Self::CtrlShiftF9 => "ctrl-shift-f9",
            Self::CtrlAltF9 => "ctrl-alt-f9",
            Self::CtrlShiftF7 => "ctrl-shift-f7",
        }
    }

    pub fn from_id(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|preset| preset.id() == value.trim())
    }

    pub const fn keys(self) -> [&'static str; 2] {
        match self {
            Self::CtrlShiftF9 => ["Ctrl+Shift+F9", "Ctrl+Shift+F10"],
            Self::CtrlAltF9 => ["Ctrl+Alt+F9", "Ctrl+Alt+F10"],
            Self::CtrlShiftF7 => ["Ctrl+Shift+F7", "Ctrl+Shift+F8"],
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::CtrlShiftF9 => "Ctrl Shift F9 / F10",
            Self::CtrlAltF9 => "Ctrl Alt F9 / F10",
            Self::CtrlShiftF7 => "Ctrl Shift F7 / F8",
        }
    }

    pub const fn menu_id(self) -> &'static str {
        match self {
            Self::CtrlShiftF9 => "preset:ctrl-shift-f9",
            Self::CtrlAltF9 => "preset:ctrl-alt-f9",
            Self::CtrlShiftF7 => "preset:ctrl-shift-f7",
        }
    }

    pub fn from_menu_id(id: &str) -> Option<Self> {
        id.strip_prefix("preset:").and_then(Self::from_id)
    }

    fn bindings(self) -> [(&'static str, Slot); 2] {
        let [toggle, visibility] = self.keys();
        [(toggle, Slot::Toggle), (visibility, Slot::Visibility)]
    }
}

pub fn status_text(active: Option<Preset>) -> String {
    match active {
        Some(preset) => format!("{STATUS_PREFIX}{}", preset.label()),
        None => format!("{STATUS_PREFIX}{TRAY_ONLY}"),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Slot {
    Toggle,
    Visibility,
}

impl Slot {
    fn action(self) -> crate::Action {
        match self {
            Self::Toggle => crate::Action::Toggle,
            Self::Visibility => crate::Action::Visibility,
        }
    }
}

trait ShortcutRegistry {
    fn register(&mut self, shortcut: &'static str, slot: Slot) -> Result<(), String>;
    fn unregister(&mut self, shortcut: &'static str) -> Result<(), String>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Selection {
    selected: Preset,
    active: Option<Preset>,
}

impl Selection {
    fn from_config(path: &Path) -> Self {
        Self {
            selected: load_preset(path).unwrap_or(Preset::DEFAULT),
            active: None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Applied { preset: Preset },
    Rejected { requested: Preset, message: String },
}

fn load_preset(path: &Path) -> Option<Preset> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| Preset::from_id(&text))
}

fn save_preset(path: &Path, preset: Preset) -> io::Result<()> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    let content = format!("{}\n", preset.id());
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(CONFIG_FILE);
    let temp = path.with_file_name(format!("{file_name}.tmp"));
    fs::write(&temp, content.as_bytes())?;
    match fs::rename(&temp, path) {
        Ok(()) => Ok(()),
        Err(_) => {
            let _ = fs::remove_file(path);
            match fs::rename(&temp, path) {
                Ok(()) => Ok(()),
                Err(_) => {
                    let _ = fs::remove_file(&temp);
                    fs::write(path, content.as_bytes())
                }
            }
        }
    }
}

fn apply_preset<R, F>(
    selection: &mut Selection,
    registry: &mut R,
    preset: Preset,
    config: &Path,
    save: &mut F,
) -> Outcome
where
    R: ShortcutRegistry + ?Sized,
    F: FnMut(&Path, Preset) -> io::Result<()>,
{
    if selection.active == Some(preset) {
        selection.selected = preset;
        return Outcome::Applied { preset };
    }

    let previous = selection.active;
    let mut registered: Vec<&'static str> = Vec::with_capacity(2);
    for (shortcut, slot) in preset.bindings() {
        match registry.register(shortcut, slot) {
            Ok(()) => registered.push(shortcut),
            Err(error) => {
                rollback(registry, &registered);
                return Outcome::Rejected {
                    requested: preset,
                    message: conflict_message(preset, shortcut, &error, previous),
                };
            }
        }
    }

    if let Err(error) = save(config, preset) {
        rollback(registry, &registered);
        return Outcome::Rejected {
            requested: preset,
            message: format!(
                "Could not save shortcut selection: {error}. {}",
                kept_text(previous)
            ),
        };
    }

    if let Some(old) = previous {
        for (shortcut, _) in old.bindings() {
            if let Err(error) = registry.unregister(shortcut) {
                eprintln!("Could not release previous shortcut {shortcut}: {error}");
            }
        }
    }

    selection.active = Some(preset);
    selection.selected = preset;
    Outcome::Applied { preset }
}

fn rollback<R: ShortcutRegistry + ?Sized>(registry: &mut R, keys: &[&'static str]) {
    for shortcut in keys.iter().rev() {
        if let Err(error) = registry.unregister(shortcut) {
            eprintln!("Could not roll back shortcut {shortcut}: {error}");
        }
    }
}

fn kept_text(kept: Option<Preset>) -> String {
    match kept {
        Some(preset) => format!("Still using {}.", preset.label()),
        None => "Tray only.".to_string(),
    }
}

fn conflict_message(requested: Preset, key: &str, error: &str, kept: Option<Preset>) -> String {
    format!(
        "{} unavailable ({}): {error}. {}",
        requested.label(),
        key,
        kept_text(kept)
    )
}

struct AppShortcuts {
    app: AppHandle,
}

impl ShortcutRegistry for AppShortcuts {
    fn register(&mut self, shortcut: &'static str, slot: Slot) -> Result<(), String> {
        self.app
            .global_shortcut()
            .on_shortcut(shortcut, move |app, _, event| {
                if event.state() == ShortcutState::Pressed {
                    crate::dispatch(app, slot.action());
                }
            })
            .map_err(|error| error.to_string())
    }

    fn unregister(&mut self, shortcut: &'static str) -> Result<(), String> {
        self.app
            .global_shortcut()
            .unregister(shortcut)
            .map_err(|error| error.to_string())
    }
}

struct Controls {
    selection: Mutex<Selection>,
    checks: [(Preset, CheckMenuItem<Wry>); 3],
    status: MenuItem<Wry>,
    config: PathBuf,
}

impl Controls {
    fn set_checks(&self, selected: Preset) {
        for (preset, item) in &self.checks {
            if let Err(error) = item.set_checked(*preset == selected) {
                eprintln!("Could not update shortcut menu: {error}");
            }
        }
    }

    fn set_status(&self, text: &str) {
        if let Err(error) = self.status.set_text(text) {
            eprintln!("Could not update shortcut status: {error}");
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

fn sync_menu(controls: &Controls, selection: &Selection, outcome: &Outcome) {
    controls.set_checks(selection.selected);
    match outcome {
        Outcome::Applied { preset } => controls.set_status(&status_text(Some(*preset))),
        Outcome::Rejected { message, .. } => controls.set_status(message),
    }
}

fn publish_outcome(app: &AppHandle, selection: &Selection, outcome: &Outcome) {
    let _ = app.emit(SHORTCUTS_EVENT, status_text(selection.active));
    if let Outcome::Rejected { requested, message } = outcome {
        eprintln!("Shortcut preset {} rejected: {message}", requested.label());
        let _ = app.emit(SHORTCUT_ERROR_EVENT, message.clone());
    }
}

fn select_preset(app: &AppHandle, preset: Preset) {
    let Some(controls) = app.try_state::<Controls>() else {
        return;
    };
    let mut selection = lock(&controls.selection);
    let mut registry = AppShortcuts { app: app.clone() };
    let outcome = apply_preset(
        &mut selection,
        &mut registry,
        preset,
        &controls.config,
        &mut save_preset,
    );
    let current = *selection;
    sync_menu(&controls, &current, &outcome);
    drop(selection);
    publish_outcome(app, &current, &outcome);
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        ID_RECOVER => crate::dispatch(app, crate::Action::Recover),
        ID_INTERACT => crate::dispatch(app, crate::Action::Toggle),
        ID_VISIBILITY => crate::dispatch(app, crate::Action::Visibility),
        ID_EDIT => crate::dispatch(app, crate::Action::Edit),
        ID_QUIT => app.exit(0),
        _ => {
            if let Some(preset) = Preset::from_menu_id(id) {
                select_preset(app, preset);
            }
        }
    }
}

fn config_path(app: &tauri::App) -> PathBuf {
    app.path()
        .app_config_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .or_else(|_| app.path().app_data_dir())
        .map(|dir| dir.join(CONFIG_FILE))
        .unwrap_or_else(|_| PathBuf::from(CONFIG_FILE))
}

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    let config = config_path(app);
    let initial = Selection::from_config(&config);
    let selected = initial.selected;

    let checks = [
        (
            Preset::CtrlShiftF9,
            CheckMenuItem::with_id(
                app,
                Preset::CtrlShiftF9.menu_id(),
                Preset::CtrlShiftF9.label(),
                true,
                selected == Preset::CtrlShiftF9,
                None::<&str>,
            )?,
        ),
        (
            Preset::CtrlAltF9,
            CheckMenuItem::with_id(
                app,
                Preset::CtrlAltF9.menu_id(),
                Preset::CtrlAltF9.label(),
                true,
                selected == Preset::CtrlAltF9,
                None::<&str>,
            )?,
        ),
        (
            Preset::CtrlShiftF7,
            CheckMenuItem::with_id(
                app,
                Preset::CtrlShiftF7.menu_id(),
                Preset::CtrlShiftF7.label(),
                true,
                selected == Preset::CtrlShiftF7,
                None::<&str>,
            )?,
        ),
    ];

    let status = MenuItem::with_id(app, ID_STATUS, status_text(None), false, None::<&str>)?;
    let shortcut_settings = SubmenuBuilder::new(app, "Shortcut settings")
        .item(&status)
        .separator()
        .item(&checks[0].1)
        .item(&checks[1].1)
        .item(&checks[2].1)
        .build()?;

    let recover = MenuItem::with_id(app, ID_RECOVER, "Recover", true, None::<&str>)?;
    let interact = MenuItem::with_id(app, ID_INTERACT, "Interact", true, None::<&str>)?;
    let visibility = MenuItem::with_id(app, ID_VISIBILITY, "Hide/show", true, None::<&str>)?;
    let edit = MenuItem::with_id(app, ID_EDIT, "Edit", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, ID_QUIT, "Quit", true, None::<&str>)?;

    let menu = MenuBuilder::new(app)
        .item(&recover)
        .item(&interact)
        .item(&visibility)
        .item(&edit)
        .separator()
        .item(&shortcut_settings)
        .separator()
        .item(&quit)
        .build()?;

    app.manage(Controls {
        selection: Mutex::new(initial),
        checks,
        status,
        config,
    });

    let mut tray = TrayIconBuilder::<Wry>::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Lazy Desktop")
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()));
    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }
    tray.build(app)?;

    select_preset(app.handle(), selected);
    Ok(())
}

#[tauri::command]
pub fn shortcuts(app: AppHandle) -> String {
    let active = app
        .try_state::<Controls>()
        .map(|controls| lock(&controls.selection).active)
        .unwrap_or(None);
    status_text(active)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[derive(Default)]
    struct FakeRegistry {
        active: Vec<(&'static str, Slot)>,
        fail_register: Option<&'static str>,
        fail_unregister: Option<&'static str>,
    }

    impl FakeRegistry {
        fn keys(&self) -> Vec<&'static str> {
            self.active.iter().map(|(key, _)| *key).collect()
        }
    }

    impl ShortcutRegistry for FakeRegistry {
        fn register(&mut self, shortcut: &'static str, slot: Slot) -> Result<(), String> {
            if self.fail_register == Some(shortcut) {
                return Err("HotKey already registered".to_string());
            }
            if self.active.iter().any(|(key, _)| *key == shortcut) {
                return Err("already registered".to_string());
            }
            self.active.push((shortcut, slot));
            Ok(())
        }

        fn unregister(&mut self, shortcut: &'static str) -> Result<(), String> {
            if self.fail_unregister == Some(shortcut) {
                return Err("not unregistered".to_string());
            }
            self.active.retain(|(key, _)| *key != shortcut);
            Ok(())
        }
    }

    fn temp_file(name: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let mut path = std::env::temp_dir();
        path.push(format!(
            "lazy-desktop-controls-{}-{}-{}.conf",
            std::process::id(),
            name,
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_file(&path);
        path
    }

    fn selection(selected: Preset) -> Selection {
        Selection {
            selected,
            active: None,
        }
    }

    #[test]
    fn presets_have_expected_shortcuts_and_status_text() {
        assert_eq!(Preset::ALL.len(), 3);
        assert_eq!(
            Preset::CtrlShiftF9.keys(),
            ["Ctrl+Shift+F9", "Ctrl+Shift+F10"]
        );
        assert_eq!(Preset::CtrlAltF9.keys(), ["Ctrl+Alt+F9", "Ctrl+Alt+F10"]);
        assert_eq!(
            Preset::CtrlShiftF7.keys(),
            ["Ctrl+Shift+F7", "Ctrl+Shift+F8"]
        );
        assert_eq!(Preset::CtrlShiftF9.label(), "Ctrl Shift F9 / F10");
        assert_eq!(Preset::CtrlAltF9.label(), "Ctrl Alt F9 / F10");
        assert_eq!(Preset::CtrlShiftF7.label(), "Ctrl Shift F7 / F8");
        assert_eq!(
            status_text(Some(Preset::CtrlAltF9)),
            "Shortcuts: Ctrl Alt F9 / F10"
        );
        assert_eq!(status_text(None), "Shortcuts: Tray only");

        for preset in Preset::ALL {
            assert_eq!(Preset::from_id(preset.id()), Some(preset));
            assert_eq!(Preset::from_menu_id(preset.menu_id()), Some(preset));
        }
        assert_eq!(Preset::from_id("bogus"), None);
        assert_eq!(Preset::from_menu_id("other:ctrl-shift-f9"), None);
    }

    #[test]
    fn saves_and_loads_selected_preset() {
        let path = temp_file("persist");
        save_preset(&path, Preset::CtrlAltF9).unwrap();
        assert_eq!(load_preset(&path), Some(Preset::CtrlAltF9));
        assert_eq!(fs::read_to_string(&path).unwrap().trim(), "ctrl-alt-f9");
        assert_eq!(Selection::from_config(&path).selected, Preset::CtrlAltF9);

        let missing = temp_file("missing");
        assert_eq!(load_preset(&missing), None);
        assert_eq!(Selection::from_config(&missing).selected, Preset::DEFAULT);

        save_preset(&path, Preset::CtrlShiftF7).unwrap();
        assert_eq!(load_preset(&path), Some(Preset::CtrlShiftF7));

        fs::write(&path, "garbage").unwrap();
        assert_eq!(Selection::from_config(&path).selected, Preset::DEFAULT);
        let _ = fs::remove_file(&path);

        let root = temp_file("nested");
        let nested = root.join("one").join("two").join("shortcuts.conf");
        save_preset(&nested, Preset::CtrlAltF9).unwrap();
        assert_eq!(load_preset(&nested), Some(Preset::CtrlAltF9));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn applying_preset_registers_pair_and_persists() {
        let path = temp_file("apply");
        let mut state = Selection::from_config(&path);
        let mut registry = FakeRegistry::default();

        let outcome = apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlAltF9,
            &path,
            &mut save_preset,
        );

        assert_eq!(
            outcome,
            Outcome::Applied {
                preset: Preset::CtrlAltF9
            }
        );
        assert_eq!(state.active, Some(Preset::CtrlAltF9));
        assert_eq!(state.selected, Preset::CtrlAltF9);
        assert_eq!(
            registry.active,
            vec![
                ("Ctrl+Alt+F9", Slot::Toggle),
                ("Ctrl+Alt+F10", Slot::Visibility),
            ]
        );
        assert_eq!(load_preset(&path), Some(Preset::CtrlAltF9));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn switching_preset_releases_previous_pair() {
        let path = temp_file("switch");
        let mut state = selection(Preset::CtrlShiftF9);
        let mut registry = FakeRegistry::default();
        apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF9,
            &path,
            &mut save_preset,
        );

        let outcome = apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF7,
            &path,
            &mut save_preset,
        );

        assert_eq!(
            outcome,
            Outcome::Applied {
                preset: Preset::CtrlShiftF7
            }
        );
        assert_eq!(state.active, Some(Preset::CtrlShiftF7));
        assert_eq!(state.selected, Preset::CtrlShiftF7);
        assert_eq!(
            registry.active,
            vec![
                ("Ctrl+Shift+F7", Slot::Toggle),
                ("Ctrl+Shift+F8", Slot::Visibility),
            ]
        );
        assert_eq!(load_preset(&path), Some(Preset::CtrlShiftF7));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn conflict_on_second_shortcut_rolls_back_and_keeps_previous() {
        let path = temp_file("conflict-kept");
        let mut state = selection(Preset::CtrlShiftF9);
        let mut registry = FakeRegistry::default();
        apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF9,
            &path,
            &mut save_preset,
        );
        let persisted_before = fs::read_to_string(&path).unwrap();

        registry.fail_register = Some("Ctrl+Shift+F8");
        let outcome = apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF7,
            &path,
            &mut save_preset,
        );

        match outcome {
            Outcome::Rejected { requested, message } => {
                assert_eq!(requested, Preset::CtrlShiftF7);
                assert!(message.contains("Ctrl Shift F7 / F8"));
                assert!(message.contains("Ctrl+Shift+F8"));
                assert!(message.contains("HotKey already registered"));
                assert!(message.contains("Ctrl Shift F9 / F10"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, Some(Preset::CtrlShiftF9));
        assert_eq!(state.selected, Preset::CtrlShiftF9);
        assert_eq!(
            registry.active,
            vec![
                ("Ctrl+Shift+F9", Slot::Toggle),
                ("Ctrl+Shift+F10", Slot::Visibility),
            ]
        );
        assert!(!registry.keys().contains(&"Ctrl+Shift+F7"));
        assert_eq!(fs::read_to_string(&path).unwrap(), persisted_before);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn initial_conflict_leaves_tray_only_and_no_partial_registration() {
        let path = temp_file("conflict-initial");
        let mut state = Selection::from_config(&path);
        let mut registry = FakeRegistry::default();
        registry.fail_register = Some("Ctrl+Shift+F10");

        let outcome = apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF9,
            &path,
            &mut save_preset,
        );

        match outcome {
            Outcome::Rejected { requested, message } => {
                assert_eq!(requested, Preset::CtrlShiftF9);
                assert!(message.contains("Tray only"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, None);
        assert_eq!(state.selected, Preset::CtrlShiftF9);
        assert_eq!(status_text(state.active), "Shortcuts: Tray only");
        assert!(registry.active.is_empty());
        assert!(!path.exists());
    }

    #[test]
    fn config_write_failure_rolls_back_new_shortcuts() {
        let path = temp_file("save-fail");
        let mut state = selection(Preset::CtrlShiftF9);
        let mut registry = FakeRegistry::default();
        apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF9,
            &path,
            &mut save_preset,
        );
        let persisted_before = fs::read_to_string(&path).unwrap();

        let mut failing = |_: &Path, _: Preset| -> io::Result<()> {
            Err(io::Error::new(io::ErrorKind::PermissionDenied, "denied"))
        };
        let outcome = apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlAltF9,
            &path,
            &mut failing,
        );

        match outcome {
            Outcome::Rejected { requested, message } => {
                assert_eq!(requested, Preset::CtrlAltF9);
                assert!(message.contains("denied"));
                assert!(message.contains("Ctrl Shift F9 / F10"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, Some(Preset::CtrlShiftF9));
        assert_eq!(state.selected, Preset::CtrlShiftF9);
        assert_eq!(
            registry.active,
            vec![
                ("Ctrl+Shift+F9", Slot::Toggle),
                ("Ctrl+Shift+F10", Slot::Visibility),
            ]
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), persisted_before);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn reapplying_active_preset_is_a_noop() {
        let path = temp_file("noop");
        let mut state = selection(Preset::CtrlShiftF9);
        let mut registry = FakeRegistry::default();
        apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF9,
            &path,
            &mut save_preset,
        );

        registry.fail_register = Some("Ctrl+Shift+F9");
        let outcome = apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF9,
            &path,
            &mut save_preset,
        );

        assert_eq!(
            outcome,
            Outcome::Applied {
                preset: Preset::CtrlShiftF9
            }
        );
        assert_eq!(
            registry.active,
            vec![
                ("Ctrl+Shift+F9", Slot::Toggle),
                ("Ctrl+Shift+F10", Slot::Visibility),
            ]
        );
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn unregister_failure_during_switch_keeps_new_selection() {
        let path = temp_file("unregister-fail");
        let mut state = selection(Preset::CtrlShiftF9);
        let mut registry = FakeRegistry::default();
        apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlShiftF9,
            &path,
            &mut save_preset,
        );

        registry.fail_unregister = Some("Ctrl+Shift+F9");
        let outcome = apply_preset(
            &mut state,
            &mut registry,
            Preset::CtrlAltF9,
            &path,
            &mut save_preset,
        );

        assert_eq!(
            outcome,
            Outcome::Applied {
                preset: Preset::CtrlAltF9
            }
        );
        assert_eq!(state.active, Some(Preset::CtrlAltF9));
        assert_eq!(load_preset(&path), Some(Preset::CtrlAltF9));
        assert!(registry.active.contains(&("Ctrl+Alt+F9", Slot::Toggle)));
        assert!(
            registry
                .active
                .contains(&("Ctrl+Alt+F10", Slot::Visibility))
        );
        let _ = fs::remove_file(&path);
    }
}
