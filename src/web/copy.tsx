'use client';

import { useEffect, useRef, useState } from 'react';

/** The original text stays selectable. Also show it on failure for links with no visible URL. */
export function CopyButton({ text, label = 'Copy', name, fallback = false }: { text: string; label?: string; name?: string; fallback?: boolean }) {
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setMessage('');
    return () => clearTimeout(timer.current);
  }, [text]);
  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Copied!');
      timer.current = setTimeout(() => setMessage(''), 2400);
    } catch {
      setMessage('Copy failed. Select the text and copy it manually.');
    }
  }
  return (
    <span className="copy">
      <button type="button" onClick={copy} aria-label={name ? `${label} ${name}` : undefined}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
          <rect x="5.5" y="5.5" width="9" height="9" rx="2" /><path d="M10.5 3v-.2A1.3 1.3 0 0 0 9.2 1.5H3a1.5 1.5 0 0 0-1.5 1.5v6.2A1.3 1.3 0 0 0 2.8 10.5H3" />
        </svg>
        {message === 'Copied!' ? message : label}
      </button>
      <span role="status" className={message === 'Copied!' ? 'sr' : 'copy-error'}>{message}{fallback && message.startsWith('Copy failed') ? <code>{text}</code> : null}</span>
    </span>
  );
}

export function Command({ text }: { text: string }) {
  return <div className="command"><pre><code>{text}</code></pre><CopyButton text={text} name={text} /></div>;
}

/** Native radios switch the installers even without hydration. Never undo a manual choice. */
export function Installer({ origin }: { origin: string }) {
  const windows = useRef<HTMLInputElement>(null);
  const chosen = useRef(false);
  useEffect(() => {
    if (!chosen.current && windows.current && /Windows|Win32|Win64/i.test(navigator.userAgent + ' ' + navigator.platform)) {
      windows.current.checked = true;
    }
  }, []);
  return (
    <div className="terminal" role="group" aria-label="Install commands" onChange={() => { chosen.current = true; }}>
      <input type="radio" name="os" id="os-unix" defaultChecked />
      <label htmlFor="os-unix">macOS and Linux</label>
      <input type="radio" name="os" id="os-windows" ref={windows} />
      <label htmlFor="os-windows">Windows PowerShell</label>
      <Command text={`curl -fsSL ${origin}/install.sh | sh`} />
      <Command text={`irm ${origin}/install.ps1 | iex`} />
    </div>
  );
}
