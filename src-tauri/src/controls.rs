//! Tray controls and global shortcut presets.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::{Mutex, MutexGuard};

use tauri::menu::{CheckMenuItem, MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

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

#[derive(Clone, Debug, PartialEq, Eq)]
struct Binding {
    label: String,
    hotkey: Shortcut,
}

impl Binding {
    fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("Enter a shortcut such as Ctrl+Shift+K.".to_string());
        }
        let hotkey = Shortcut::from_str(trimmed)
            .map_err(|error| format!("Shortcut \"{trimmed}\" is not valid: {error}"))?;
        let strong = Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER;
        let shift_allowed = hotkey.mods == Modifiers::SHIFT
            && (hotkey.key == Code::Tab
                || hotkey
                    .key
                    .to_string()
                    .strip_prefix('F')
                    .and_then(|n| n.parse::<u8>().ok())
                    .is_some_and(|n| (1..=24).contains(&n)));
        if !hotkey.mods.intersects(strong) && !shift_allowed {
            return Err(format!(
                "Shortcut \"{trimmed}\" could interfere with normal typing. Use Ctrl, Alt or Super, or pair Shift with Tab or F1–F24."
            ));
        }
        Ok(Self {
            label: human_label(hotkey),
            hotkey,
        })
    }
}

fn human_label(hotkey: Shortcut) -> String {
    let mut parts: Vec<String> = Vec::with_capacity(5);
    if hotkey.mods.contains(Modifiers::CONTROL) {
        parts.push("Ctrl".to_string());
    }
    if hotkey.mods.contains(Modifiers::ALT) {
        parts.push("Alt".to_string());
    }
    if hotkey.mods.contains(Modifiers::SHIFT) {
        parts.push("Shift".to_string());
    }
    if hotkey.mods.contains(Modifiers::SUPER) {
        parts.push("Super".to_string());
    }
    parts.push(key_label(hotkey.key));
    parts.join("+")
}

fn key_label(code: Code) -> String {
    let name = code.to_string();
    if let Some(letter) = name.strip_prefix("Key").filter(|letter| letter.len() == 1) {
        return letter.to_string();
    }
    if let Some(digit) = name.strip_prefix("Digit").filter(|digit| {
        digit.len() == 1 && digit.chars().all(|character| character.is_ascii_digit())
    }) {
        return digit.to_string();
    }
    name
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ShortcutPair {
    toggle: Binding,
    visibility: Binding,
}

impl ShortcutPair {
    fn from_inputs(toggle: &str, visibility: &str) -> Result<Self, String> {
        let toggle =
            Binding::parse(toggle).map_err(|error| format!("Interact shortcut: {error}"))?;
        let visibility =
            Binding::parse(visibility).map_err(|error| format!("Visibility shortcut: {error}"))?;
        if toggle.hotkey == visibility.hotkey {
            return Err(format!(
                "Interact and visibility cannot use the same shortcut ({}).",
                toggle.label
            ));
        }
        Ok(Self { toggle, visibility })
    }

    fn keys(&self) -> [String; 2] {
        [self.toggle.label.clone(), self.visibility.label.clone()]
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Choice {
    Preset(Preset),
    Custom(ShortcutPair),
}

impl Choice {
    fn bindings(&self) -> [(&str, Slot); 2] {
        match self {
            Self::Preset(preset) => {
                let [toggle, visibility] = preset.keys();
                [(toggle, Slot::Toggle), (visibility, Slot::Visibility)]
            }
            Self::Custom(pair) => [
                (pair.toggle.label.as_str(), Slot::Toggle),
                (pair.visibility.label.as_str(), Slot::Visibility),
            ],
        }
    }

    fn keys(&self) -> [String; 2] {
        let [(toggle, _), (visibility, _)] = self.bindings();
        [toggle.to_string(), visibility.to_string()]
    }

    fn label(&self) -> String {
        match self {
            Self::Preset(preset) => preset.label().to_string(),
            Self::Custom(pair) => format!("{} / {}", pair.toggle.label, pair.visibility.label),
        }
    }

    fn preset(&self) -> Option<Preset> {
        match self {
            Self::Preset(preset) => Some(*preset),
            Self::Custom(_) => None,
        }
    }

    fn from_pair(pair: ShortcutPair) -> Self {
        let [toggle, visibility] = pair.keys();
        for preset in Preset::ALL {
            let [preset_toggle, preset_visibility] = preset.keys();
            if preset_toggle == toggle.as_str() && preset_visibility == visibility.as_str() {
                return Self::Preset(preset);
            }
        }
        Self::Custom(pair)
    }
}

fn status_for(active: Option<&Choice>) -> String {
    match active {
        Some(Choice::Preset(preset)) => status_text(Some(*preset)),
        Some(Choice::Custom(pair)) => format!(
            "{STATUS_PREFIX}{} / {}",
            pair.toggle.label, pair.visibility.label
        ),
        None => status_text(None),
    }
}

trait ShortcutRegistry {
    fn register(&mut self, shortcut: &str, slot: Slot) -> Result<(), String>;
    fn unregister(&mut self, shortcut: &str) -> Result<(), String>;
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Selection {
    selected: Choice,
    active: Option<Choice>,
}

impl Selection {
    fn from_config(path: &Path) -> Self {
        Self {
            selected: load_choice(path).unwrap_or(Choice::Preset(Preset::DEFAULT)),
            active: None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Applied { choice: Choice },
    Rejected { requested: Choice, message: String },
}

#[cfg(test)]
fn load_preset(path: &Path) -> Option<Preset> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| Preset::from_id(&text))
}

fn load_choice(path: &Path) -> Option<Choice> {
    let text = fs::read_to_string(path).ok()?;
    parse_config(&text)
}

fn parse_config(text: &str) -> Option<Choice> {
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix("custom:") {
        let (toggle, visibility) = rest.split_once('|')?;
        let pair = ShortcutPair::from_inputs(toggle, visibility).ok()?;
        return Some(Choice::Custom(pair));
    }
    Preset::from_id(trimmed).map(Choice::Preset)
}

fn write_config(path: &Path, content: &str) -> io::Result<()> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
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

fn save_preset(path: &Path, preset: Preset) -> io::Result<()> {
    write_config(path, &format!("{}\n", preset.id()))
}

fn save_choice(path: &Path, choice: &Choice) -> io::Result<()> {
    match choice {
        Choice::Preset(preset) => save_preset(path, *preset),
        Choice::Custom(pair) => {
            let [toggle, visibility] = pair.keys();
            write_config(path, &format!("custom:{toggle}|{visibility}\n"))
        }
    }
}

fn binding_pairs(choice: &Choice) -> Vec<(String, Slot)> {
    choice
        .bindings()
        .into_iter()
        .map(|(key, slot)| (key.to_string(), slot))
        .collect()
}

fn slot_of(pairs: &[(String, Slot)], key: &str) -> Option<Slot> {
    pairs
        .iter()
        .find(|(candidate, _)| candidate == key)
        .map(|(_, slot)| *slot)
}

fn apply_choice<R, F>(
    selection: &mut Selection,
    registry: &mut R,
    choice: Choice,
    config: &Path,
    save: &mut F,
) -> Outcome
where
    R: ShortcutRegistry + ?Sized,
    F: FnMut(&Path, &Choice) -> io::Result<()>,
{
    if selection.active.as_ref() == Some(&choice) {
        selection.selected = choice.clone();
        return Outcome::Applied { choice };
    }

    let new = binding_pairs(&choice);
    if new.len() == 2 && new[0].0 == new[1].0 {
        let message = format!(
            "Interact and visibility cannot use the same shortcut ({}). {}",
            new[0].0,
            kept_text(selection.active.as_ref())
        );
        return Outcome::Rejected {
            requested: choice,
            message,
        };
    }

    let previous = selection.active.as_ref();
    let old = previous.map(binding_pairs).unwrap_or_default();
    let mut fresh: Vec<(String, Slot)> = Vec::new();
    let mut remapped: Vec<(String, Slot)> = Vec::new();
    for (key, slot) in &new {
        match slot_of(&old, key) {
            None => fresh.push((key.clone(), *slot)),
            Some(old_slot) if old_slot == *slot => {}
            Some(_) => remapped.push((key.clone(), *slot)),
        }
    }
    let removed: Vec<(String, Slot)> = old
        .iter()
        .filter(|(key, _)| slot_of(&new, key).is_none())
        .cloned()
        .collect();
    let displaced: Vec<(String, Slot)> = old
        .iter()
        .filter(|(key, slot)| matches!(slot_of(&new, key), Some(new_slot) if new_slot != *slot))
        .cloned()
        .collect();

    let mut registered_new: Vec<String> = Vec::with_capacity(2);
    for (key, slot) in &fresh {
        if let Err(error) = registry.register(key, *slot) {
            rollback(registry, &registered_new);
            let message = conflict_message(&choice, key, &error, previous);
            return Outcome::Rejected {
                requested: choice,
                message,
            };
        }
        registered_new.push(key.clone());
    }

    let mut released: Vec<(String, Slot)> = Vec::with_capacity(displaced.len());
    for (key, slot) in &displaced {
        match registry.unregister(key) {
            Ok(()) => released.push((key.clone(), *slot)),
            Err(error) => {
                rollback(registry, &registered_new);
                restore(registry, &released);
                let message = conflict_message(
                    &choice,
                    key,
                    &format!("could not release previous shortcut: {error}"),
                    previous,
                );
                return Outcome::Rejected {
                    requested: choice,
                    message,
                };
            }
        }
    }

    for (key, slot) in &remapped {
        if let Err(error) = registry.register(key, *slot) {
            rollback(registry, &registered_new);
            restore(registry, &released);
            let message = conflict_message(&choice, key, &error, previous);
            return Outcome::Rejected {
                requested: choice,
                message,
            };
        }
        registered_new.push(key.clone());
    }

    if let Err(error) = save(config, &choice) {
        rollback(registry, &registered_new);
        restore(registry, &released);
        let message = format!(
            "Could not save shortcut selection: {error}. {}",
            kept_text(previous)
        );
        return Outcome::Rejected {
            requested: choice,
            message,
        };
    }

    for (shortcut, _) in &removed {
        if let Err(error) = registry.unregister(shortcut) {
            eprintln!("Could not release previous shortcut {shortcut}: {error}");
        }
    }

    selection.active = Some(choice.clone());
    selection.selected = choice.clone();
    Outcome::Applied { choice }
}

fn rollback<R: ShortcutRegistry + ?Sized>(registry: &mut R, keys: &[String]) {
    for shortcut in keys.iter().rev() {
        if let Err(error) = registry.unregister(shortcut) {
            eprintln!("Could not roll back shortcut {shortcut}: {error}");
        }
    }
}

fn restore<R: ShortcutRegistry + ?Sized>(registry: &mut R, released: &[(String, Slot)]) {
    for (shortcut, slot) in released {
        if let Err(error) = registry.register(shortcut, *slot) {
            eprintln!("Could not restore shortcut {shortcut}: {error}");
        }
    }
}

fn kept_text(kept: Option<&Choice>) -> String {
    match kept {
        Some(choice) => format!("Still using {}.", choice.label()),
        None => "Tray only.".to_string(),
    }
}

fn conflict_message(requested: &Choice, key: &str, error: &str, kept: Option<&Choice>) -> String {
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
    fn register(&mut self, shortcut: &str, slot: Slot) -> Result<(), String> {
        let hotkey = Shortcut::from_str(shortcut).map_err(|error| error.to_string())?;
        self.app
            .global_shortcut()
            .on_shortcut(hotkey, move |app, _, event| {
                if event.state() == ShortcutState::Pressed {
                    crate::dispatch(app, slot.action());
                }
            })
            .map_err(|error| error.to_string())
    }

    fn unregister(&mut self, shortcut: &str) -> Result<(), String> {
        let hotkey = Shortcut::from_str(shortcut).map_err(|error| error.to_string())?;
        self.app
            .global_shortcut()
            .unregister(hotkey)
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
    fn set_checks(&self, selected: Option<Preset>) {
        for (preset, item) in &self.checks {
            if let Err(error) = item.set_checked(Some(*preset) == selected) {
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
    controls.set_checks(selection.selected.preset());
    match outcome {
        Outcome::Applied { choice } => controls.set_status(&status_for(Some(choice))),
        Outcome::Rejected { message, .. } => controls.set_status(message),
    }
}

fn publish_outcome(app: &AppHandle, selection: &Selection, outcome: &Outcome) {
    let _ = app.emit(SHORTCUTS_EVENT, status_for(selection.active.as_ref()));
    if let Outcome::Rejected { requested, message } = outcome {
        eprintln!("Shortcut {} rejected: {message}", requested.label());
        let _ = app.emit(SHORTCUT_ERROR_EVENT, message.clone());
    }
}

fn select_choice(app: &AppHandle, choice: Choice) {
    let Some(controls) = app.try_state::<Controls>() else {
        return;
    };
    let mut selection = lock(&controls.selection);
    let mut registry = AppShortcuts { app: app.clone() };
    let outcome = apply_choice(
        &mut selection,
        &mut registry,
        choice,
        &controls.config,
        &mut save_choice,
    );
    let current = selection.clone();
    sync_menu(&controls, &current, &outcome);
    drop(selection);
    publish_outcome(app, &current, &outcome);
}

fn select_preset(app: &AppHandle, preset: Preset) {
    select_choice(app, Choice::Preset(preset));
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
    let selected = initial.selected.clone();
    let selected_preset = selected.preset();

    let checks = [
        (
            Preset::CtrlShiftF9,
            CheckMenuItem::with_id(
                app,
                Preset::CtrlShiftF9.menu_id(),
                Preset::CtrlShiftF9.label(),
                true,
                selected_preset == Some(Preset::CtrlShiftF9),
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
                selected_preset == Some(Preset::CtrlAltF9),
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
                selected_preset == Some(Preset::CtrlShiftF7),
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

    select_choice(app.handle(), selected);
    Ok(())
}

#[tauri::command]
pub fn shortcuts(app: AppHandle) -> String {
    let active = app
        .try_state::<Controls>()
        .map(|controls| lock(&controls.selection).active.clone())
        .unwrap_or(None);
    status_for(active.as_ref())
}

#[tauri::command]
pub fn shortcut_keys(app: AppHandle) -> [String; 2] {
    app.try_state::<Controls>()
        .map(|controls| lock(&controls.selection).selected.keys())
        .unwrap_or_else(|| Choice::Preset(Preset::DEFAULT).keys())
}

#[tauri::command]
pub fn set_shortcuts(app: AppHandle, toggle: String, visibility: String) -> Result<(), String> {
    let Some(controls) = app.try_state::<Controls>() else {
        return Err("Shortcut controls unavailable.".to_string());
    };
    let mut selection = lock(&controls.selection);
    let choice = match ShortcutPair::from_inputs(&toggle, &visibility) {
        Ok(pair) => Choice::from_pair(pair),
        Err(error) => {
            let message = format!("{error} {}", kept_text(selection.active.as_ref()));
            let current = selection.clone();
            drop(selection);
            controls.set_status(&message);
            let _ = app.emit(SHORTCUTS_EVENT, status_for(current.active.as_ref()));
            eprintln!("Shortcut update rejected: {message}");
            let _ = app.emit(SHORTCUT_ERROR_EVENT, message.clone());
            return Err(message);
        }
    };
    let mut registry = AppShortcuts { app: app.clone() };
    let outcome = apply_choice(
        &mut selection,
        &mut registry,
        choice,
        &controls.config,
        &mut save_choice,
    );
    let current = selection.clone();
    sync_menu(&controls, &current, &outcome);
    drop(selection);
    publish_outcome(&app, &current, &outcome);
    match outcome {
        Outcome::Applied { .. } => Ok(()),
        Outcome::Rejected { message, .. } => Err(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[derive(Default)]
    struct FakeRegistry {
        active: Vec<(String, Slot)>,
        fail_register: Option<&'static str>,
        fail_unregister: Option<&'static str>,
    }

    impl FakeRegistry {
        fn keys(&self) -> Vec<&str> {
            self.active.iter().map(|(key, _)| key.as_str()).collect()
        }

        fn has(&self, key: &str, slot: Slot) -> bool {
            self.active
                .iter()
                .any(|(registered, registered_slot)| registered == key && *registered_slot == slot)
        }
    }

    impl ShortcutRegistry for FakeRegistry {
        fn register(&mut self, shortcut: &str, slot: Slot) -> Result<(), String> {
            if self.fail_register == Some(shortcut) {
                return Err("HotKey already registered".to_string());
            }
            if self.active.iter().any(|(key, _)| key == shortcut) {
                return Err("already registered".to_string());
            }
            self.active.push((shortcut.to_string(), slot));
            Ok(())
        }

        fn unregister(&mut self, shortcut: &str) -> Result<(), String> {
            if self.fail_unregister == Some(shortcut) {
                return Err("not unregistered".to_string());
            }
            self.active.retain(|(key, _)| key != shortcut);
            Ok(())
        }
    }

    fn pairs(entries: &[(&str, Slot)]) -> Vec<(String, Slot)> {
        entries
            .iter()
            .map(|(key, slot)| ((*key).to_string(), *slot))
            .collect()
    }

    fn custom(toggle: &str, visibility: &str) -> Choice {
        Choice::Custom(ShortcutPair::from_inputs(toggle, visibility).unwrap())
    }

    fn apply_preset<R: ShortcutRegistry + ?Sized>(
        state: &mut Selection,
        registry: &mut R,
        preset: Preset,
        path: &Path,
        save: &mut impl FnMut(&Path, Preset) -> io::Result<()>,
    ) -> Outcome {
        let mut save_choice = |path: &Path, choice: &Choice| match choice {
            Choice::Preset(preset) => save(path, *preset),
            Choice::Custom(_) => unreachable!("preset application only saves presets"),
        };
        apply_choice(
            state,
            registry,
            Choice::Preset(preset),
            path,
            &mut save_choice,
        )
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
            selected: Choice::Preset(selected),
            active: None,
        }
    }

    #[test]
    fn parses_custom_shortcuts_to_human_readable_pairs() {
        let pair = ShortcutPair::from_inputs(" control+shift+k ", "Ctrl+Alt+F11").unwrap();
        assert_eq!(pair.keys(), ["Ctrl+Shift+K", "Ctrl+Alt+F11"]);
        let choice = Choice::Custom(pair);
        assert_eq!(choice.keys(), ["Ctrl+Shift+K", "Ctrl+Alt+F11"]);
        assert_eq!(
            status_for(Some(&choice)),
            "Shortcuts: Ctrl+Shift+K / Ctrl+Alt+F11"
        );
        assert_eq!(
            Choice::Preset(Preset::CtrlShiftF9).keys(),
            ["Ctrl+Shift+F9", "Ctrl+Shift+F10"]
        );
    }

    #[test]
    fn shift_allows_tab_and_function_keys_but_not_normal_typing() {
        for raw in [
            "Shift+K",
            "Shift+1",
            "Shift+Ctrl",
            "Shift+Alt",
            "Shift+Space",
        ] {
            assert!(Binding::parse(raw).is_err(), "{raw}");
        }
        for raw in [
            "Shift+Tab",
            "Shift+Ctrl+K",
            "Shift+Ctrl+1",
            "Shift+Alt+K",
            "Shift+Alt+1",
        ] {
            Binding::parse(raw).unwrap();
        }
        for n in 1..=24 {
            Binding::parse(&format!("Shift+F{n}")).unwrap();
        }
    }

    #[test]
    fn rejects_bare_typing_keys_and_modifier_only_shortcuts() {
        for raw in ["K", "Shift+K", "Space", "1", "", "Ctrl", "Ctrl+Shift"] {
            assert!(Binding::parse(raw).is_err(), "{raw:?} should be rejected");
        }
        let error = Binding::parse("Shift+K").unwrap_err();
        assert!(error.contains("normal typing"));
    }

    #[test]
    fn rejects_duplicate_toggle_and_visibility() {
        let error = ShortcutPair::from_inputs("Ctrl+Shift+K", "control+shift+k").unwrap_err();
        assert!(error.contains("same shortcut"));
        assert!(error.contains("Ctrl+Shift+K"));
    }

    #[test]
    fn saves_and_loads_custom_shortcuts_and_keeps_presets_compatible() {
        let path = temp_file("custom-persist");
        let pair = ShortcutPair::from_inputs(" Ctrl+Shift+K ", "ctrl+alt+f11").unwrap();
        let choice = Choice::Custom(pair);
        save_choice(&path, &choice).unwrap();
        assert_eq!(load_choice(&path), Some(choice.clone()));
        assert_eq!(Selection::from_config(&path).selected, choice);
        let saved = fs::read_to_string(&path).unwrap();
        assert!(saved.starts_with("custom:"));
        assert!(saved.contains("Ctrl+Shift+K"));

        fs::write(&path, "custom:control+shift+k|alt+ctrl+f11\n").unwrap();
        assert_eq!(load_choice(&path), Some(choice));

        save_choice(&path, &Choice::Preset(Preset::CtrlShiftF7)).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap().trim(), "ctrl-shift-f7");
        assert_eq!(
            load_choice(&path),
            Some(Choice::Preset(Preset::CtrlShiftF7))
        );

        fs::write(&path, "custom:bad\n").unwrap();
        assert_eq!(
            Selection::from_config(&path).selected,
            Choice::Preset(Preset::DEFAULT)
        );
        let _ = fs::remove_file(&path);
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
        assert_eq!(
            Selection::from_config(&path).selected,
            Choice::Preset(Preset::CtrlAltF9)
        );

        let missing = temp_file("missing");
        assert_eq!(load_preset(&missing), None);
        assert_eq!(
            Selection::from_config(&missing).selected,
            Choice::Preset(Preset::DEFAULT)
        );

        save_preset(&path, Preset::CtrlShiftF7).unwrap();
        assert_eq!(load_preset(&path), Some(Preset::CtrlShiftF7));

        fs::write(&path, "garbage").unwrap();
        assert_eq!(
            Selection::from_config(&path).selected,
            Choice::Preset(Preset::DEFAULT)
        );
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
                choice: Choice::Preset(Preset::CtrlAltF9)
            }
        );
        assert_eq!(state.active, Some(Choice::Preset(Preset::CtrlAltF9)));
        assert_eq!(state.selected, Choice::Preset(Preset::CtrlAltF9));
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Alt+F9", Slot::Toggle),
                ("Ctrl+Alt+F10", Slot::Visibility),
            ])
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
                choice: Choice::Preset(Preset::CtrlShiftF7)
            }
        );
        assert_eq!(state.active, Some(Choice::Preset(Preset::CtrlShiftF7)));
        assert_eq!(state.selected, Choice::Preset(Preset::CtrlShiftF7));
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+F7", Slot::Toggle),
                ("Ctrl+Shift+F8", Slot::Visibility),
            ])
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
                assert_eq!(requested, Choice::Preset(Preset::CtrlShiftF7));
                assert!(message.contains("Ctrl Shift F7 / F8"));
                assert!(message.contains("Ctrl+Shift+F8"));
                assert!(message.contains("HotKey already registered"));
                assert!(message.contains("Ctrl Shift F9 / F10"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, Some(Choice::Preset(Preset::CtrlShiftF9)));
        assert_eq!(state.selected, Choice::Preset(Preset::CtrlShiftF9));
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+F9", Slot::Toggle),
                ("Ctrl+Shift+F10", Slot::Visibility),
            ])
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
                assert_eq!(requested, Choice::Preset(Preset::CtrlShiftF9));
                assert!(message.contains("Tray only"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, None);
        assert_eq!(state.selected, Choice::Preset(Preset::CtrlShiftF9));
        assert_eq!(status_for(state.active.as_ref()), "Shortcuts: Tray only");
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
                assert_eq!(requested, Choice::Preset(Preset::CtrlAltF9));
                assert!(message.contains("denied"));
                assert!(message.contains("Ctrl Shift F9 / F10"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, Some(Choice::Preset(Preset::CtrlShiftF9)));
        assert_eq!(state.selected, Choice::Preset(Preset::CtrlShiftF9));
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+F9", Slot::Toggle),
                ("Ctrl+Shift+F10", Slot::Visibility),
            ])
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
                choice: Choice::Preset(Preset::CtrlShiftF9)
            }
        );
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+F9", Slot::Toggle),
                ("Ctrl+Shift+F10", Slot::Visibility),
            ])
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
                choice: Choice::Preset(Preset::CtrlAltF9)
            }
        );
        assert_eq!(state.active, Some(Choice::Preset(Preset::CtrlAltF9)));
        assert_eq!(load_preset(&path), Some(Preset::CtrlAltF9));
        assert!(registry.has("Ctrl+Alt+F9", Slot::Toggle));
        assert!(registry.has("Ctrl+Alt+F10", Slot::Visibility));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn applying_custom_registers_pair_persists_and_reloads() {
        let path = temp_file("custom-apply");
        let mut state = Selection::from_config(&path);
        let mut registry = FakeRegistry::default();
        let target = custom("Ctrl+Shift+K", "Ctrl+Alt+F11");

        let outcome = apply_choice(
            &mut state,
            &mut registry,
            target.clone(),
            &path,
            &mut save_choice,
        );

        assert_eq!(
            outcome,
            Outcome::Applied {
                choice: target.clone()
            }
        );
        assert_eq!(state.active, Some(target.clone()));
        assert_eq!(state.selected, target.clone());
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+K", Slot::Toggle),
                ("Ctrl+Alt+F11", Slot::Visibility),
            ])
        );
        assert_eq!(load_choice(&path), Some(target.clone()));

        let mut reloaded = Selection::from_config(&path);
        assert_eq!(reloaded.selected, target);
        assert_eq!(reloaded.active, None);
        assert_eq!(reloaded.selected.keys(), ["Ctrl+Shift+K", "Ctrl+Alt+F11"]);

        let mut restarted = FakeRegistry::default();
        let requested = reloaded.selected.clone();
        let outcome = apply_choice(
            &mut reloaded,
            &mut restarted,
            requested,
            &path,
            &mut save_choice,
        );
        assert_eq!(outcome, Outcome::Applied { choice: target });
        assert_eq!(
            restarted.active,
            pairs(&[
                ("Ctrl+Shift+K", Slot::Toggle),
                ("Ctrl+Alt+F11", Slot::Visibility),
            ])
        );
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn overlap_keeps_shared_key_and_releases_replaced_one() {
        let path = temp_file("overlap");
        let mut state = Selection::from_config(&path);
        let mut registry = FakeRegistry::default();
        let initial = custom("Ctrl+Shift+K", "Ctrl+Shift+L");
        apply_choice(&mut state, &mut registry, initial, &path, &mut save_choice);
        let target = custom("Ctrl+Shift+K", "Ctrl+Alt+F11");

        let outcome = apply_choice(
            &mut state,
            &mut registry,
            target.clone(),
            &path,
            &mut save_choice,
        );

        assert_eq!(
            outcome,
            Outcome::Applied {
                choice: target.clone()
            }
        );
        assert_eq!(state.active, Some(target.clone()));
        assert_eq!(state.selected, target.clone());
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+K", Slot::Toggle),
                ("Ctrl+Alt+F11", Slot::Visibility),
            ])
        );
        assert!(!registry.keys().contains(&"Ctrl+Shift+L"));
        assert_eq!(load_choice(&path), Some(target));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn swapping_toggle_and_visibility_updates_slots() {
        let path = temp_file("swap");
        let mut state = Selection::from_config(&path);
        let mut registry = FakeRegistry::default();
        let initial = custom("Ctrl+Shift+K", "Ctrl+Shift+L");
        apply_choice(&mut state, &mut registry, initial, &path, &mut save_choice);
        let target = custom("Ctrl+Shift+L", "Ctrl+Shift+K");

        let outcome = apply_choice(
            &mut state,
            &mut registry,
            target.clone(),
            &path,
            &mut save_choice,
        );

        assert_eq!(
            outcome,
            Outcome::Applied {
                choice: target.clone()
            }
        );
        assert_eq!(state.active, Some(target.clone()));
        assert_eq!(state.selected, target.clone());
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+L", Slot::Toggle),
                ("Ctrl+Shift+K", Slot::Visibility),
            ])
        );
        assert_eq!(load_choice(&path), Some(target));
        assert_eq!(
            status_for(state.active.as_ref()),
            "Shortcuts: Ctrl+Shift+L / Ctrl+Shift+K"
        );
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn custom_conflict_rolls_back_first_key_and_keeps_previous() {
        let path = temp_file("custom-conflict");
        let mut state = Selection::from_config(&path);
        let mut registry = FakeRegistry::default();
        let initial = custom("Ctrl+Shift+K", "Ctrl+Shift+L");
        apply_choice(
            &mut state,
            &mut registry,
            initial.clone(),
            &path,
            &mut save_choice,
        );
        let persisted_before = fs::read_to_string(&path).unwrap();

        registry.fail_register = Some("Ctrl+Alt+F11");
        let requested = custom("Ctrl+Shift+U", "Ctrl+Alt+F11");
        let outcome = apply_choice(
            &mut state,
            &mut registry,
            requested.clone(),
            &path,
            &mut save_choice,
        );

        match outcome {
            Outcome::Rejected {
                requested: rejected,
                message,
            } => {
                assert_eq!(rejected, requested);
                assert!(message.contains("Ctrl+Shift+U / Ctrl+Alt+F11"));
                assert!(message.contains("Ctrl+Alt+F11"));
                assert!(message.contains("HotKey already registered"));
                assert!(message.contains("Ctrl+Shift+K / Ctrl+Shift+L"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, Some(initial.clone()));
        assert_eq!(state.selected, initial);
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+K", Slot::Toggle),
                ("Ctrl+Shift+L", Slot::Visibility),
            ])
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), persisted_before);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn overlap_save_failure_restores_previous_pair() {
        let path = temp_file("overlap-save-fail");
        let mut state = Selection::from_config(&path);
        let mut registry = FakeRegistry::default();
        let initial = custom("Ctrl+Shift+K", "Ctrl+Shift+L");
        apply_choice(
            &mut state,
            &mut registry,
            initial.clone(),
            &path,
            &mut save_choice,
        );
        let persisted_before = fs::read_to_string(&path).unwrap();
        let target = custom("Ctrl+Shift+K", "Ctrl+Alt+F11");

        let mut failing = |_: &Path, _: &Choice| -> io::Result<()> {
            Err(io::Error::new(io::ErrorKind::PermissionDenied, "denied"))
        };
        let outcome = apply_choice(&mut state, &mut registry, target, &path, &mut failing);

        match outcome {
            Outcome::Rejected { message, .. } => {
                assert!(message.contains("denied"));
                assert!(message.contains("Ctrl+Shift+K / Ctrl+Shift+L"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, Some(initial.clone()));
        assert_eq!(state.selected, initial);
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+K", Slot::Toggle),
                ("Ctrl+Shift+L", Slot::Visibility),
            ])
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), persisted_before);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn swap_save_failure_restores_previous_slots() {
        let path = temp_file("swap-save-fail");
        let mut state = Selection::from_config(&path);
        let mut registry = FakeRegistry::default();
        let initial = custom("Ctrl+Shift+K", "Ctrl+Shift+L");
        apply_choice(
            &mut state,
            &mut registry,
            initial.clone(),
            &path,
            &mut save_choice,
        );
        let persisted_before = fs::read_to_string(&path).unwrap();
        let target = custom("Ctrl+Shift+L", "Ctrl+Shift+K");

        let mut failing = |_: &Path, _: &Choice| -> io::Result<()> {
            Err(io::Error::new(io::ErrorKind::PermissionDenied, "denied"))
        };
        let outcome = apply_choice(&mut state, &mut registry, target, &path, &mut failing);

        match outcome {
            Outcome::Rejected { message, .. } => {
                assert!(message.contains("denied"));
                assert!(message.contains("Ctrl+Shift+K / Ctrl+Shift+L"));
            }
            other => panic!("expected rejection, got {other:?}"),
        }
        assert_eq!(state.active, Some(initial.clone()));
        assert_eq!(state.selected, initial);
        assert_eq!(
            registry.active,
            pairs(&[
                ("Ctrl+Shift+K", Slot::Toggle),
                ("Ctrl+Shift+L", Slot::Visibility),
            ])
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), persisted_before);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn entering_preset_keys_selects_matching_preset() {
        let preset_pair = ShortcutPair::from_inputs("ctrl+alt+f9", "Ctrl+Alt+F10").unwrap();
        assert_eq!(
            Choice::from_pair(preset_pair),
            Choice::Preset(Preset::CtrlAltF9)
        );
        let custom_pair = ShortcutPair::from_inputs("Ctrl+Shift+K", "Ctrl+Shift+L").unwrap();
        assert_eq!(
            Choice::from_pair(custom_pair),
            custom("Ctrl+Shift+K", "Ctrl+Shift+L")
        );
    }

    #[test]
    fn tauri_shortcut_commands_have_expected_signatures() {
        let _: fn(AppHandle) -> String = shortcuts;
        let _: fn(AppHandle) -> [String; 2] = shortcut_keys;
        let _: fn(AppHandle, String, String) -> Result<(), String> = set_shortcuts;
    }
}
