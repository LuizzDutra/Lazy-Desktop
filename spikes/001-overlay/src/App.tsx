import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './App.css';

const win = getCurrentWindow();
const release = () => invoke('passive');

export default function App() {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const subscription = win.listen<boolean>('interaction', e => setActive(e.payload));
    subscription.then(() => invoke<boolean>('interactive')).then(setActive);
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') void release(); };
    window.addEventListener('keydown', escape);
    return () => {
      subscription.then(off => off());
      window.removeEventListener('keydown', escape);
    };
  }, []);
  return <main className={active ? 'active' : ''}>
    <header data-tauri-drag-region>LAZY DESKTOP <span> / 00</span><button onClick={() => win.close()} aria-label="Quit">×</button></header>
    <section><b>{active ? 'Interactive' : 'Click-through'}</b>
      <button onClick={release} disabled={!active}>{active ? 'Release · Esc' : 'Passive'}</button>
    </section>
    <textarea readOnly={!active} aria-label="Session note" placeholder="Type a note, hide the panel, then bring it back. Your text stays until you quit." />
    <footer><kbd>Ctrl Shift F9</kbd> Interact <kbd>Ctrl Shift F10</kbd> Hide</footer>
  </main>;
}
