import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './App.css';

const win = getCurrentWindow();
const release = () => invoke('passive');

function useNativeValue(event: string, command: string, initial: string) {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    let stale = false;
    const sub = win.listen<string>(event, e => {
      stale = true;
      setValue(e.payload);
    });
    sub.then(() => invoke<string>(command)).then(v => { if (!stale) setValue(v); });
    return () => { stale = true; sub.then(off => off()); };
  }, [event, command]);
  return value;
}

export default function App() {
  const mode = useNativeValue('mode', 'current_mode', 'Passive');
  const keys = useNativeValue('shortcuts', 'shortcuts', 'Tray');
  const [focused, setFocused] = useState(document.hasFocus());
  const editing = mode === 'Editing';
  const active = editing || mode === 'Interactive';
  useEffect(() => {
    const sync = () => setFocused(document.hasFocus());
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') void release(); };
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    window.addEventListener('keydown', escape);
    sync();
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      window.removeEventListener('keydown', escape);
    };
  }, []);
  const highlight = active && focused;
  return <main className={[active && 'active', highlight && 'focused', editing && 'editing'].filter(Boolean).join(' ')}>
    <header data-tauri-drag-region>LAZY DESKTOP <span>{highlight ? 'FOCUSED' : active ? 'UNFOCUSED' : ' / 01'}</span><button onClick={() => win.close()} aria-label="Quit">×</button></header>
    <section><b>{active ? mode : 'Click-through'}</b>
      {active && <button onClick={() => invoke('edit')}>{editing ? 'Done' : 'Edit'}</button>}
      <button onClick={release} disabled={!active}>{active ? 'Release · Esc' : 'Passive'}</button>
    </section>
    <textarea hidden={editing} readOnly={!active || editing} aria-label="Session note" placeholder="Type a note, hide the panel, then bring it back. Your text stays until you quit." />
    {editing && <div data-tauri-drag-region style={{height:100, cursor:'move', padding:12}}>Drag here to move the panel. Choose Done to resume typing or Esc to release focus.</div>}
    <footer><kbd>{keys}</kbd> Interact / Hide</footer>
  </main>;
}
