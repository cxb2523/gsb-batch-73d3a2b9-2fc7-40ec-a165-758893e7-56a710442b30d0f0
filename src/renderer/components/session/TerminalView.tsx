import { useEffect, useRef, useState } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { invoke } from '@/lib/ipc';
import { subscribeTerminal, terminalHandles, unseen } from '@/lib/terminalBus';
import { useSettings } from '@/store/settings';

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function themeFromCss(): ITheme {
  const light = document.documentElement.dataset.theme === 'light';
  return {
    background: cssVar('--term-bg'),
    foreground: cssVar('--text'),
    cursor: cssVar('--accent'),
    cursorAccent: cssVar('--term-bg'),
    selectionBackground: light ? '#c9d6ff' : '#3a3f6b',
    black: light ? '#2e3138' : '#1d1f24',
    brightBlack: '#5c616b',
  };
}

export function TerminalView({ sessionId, onSelection }: { sessionId: string; onSelection?: (text: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { scrollback, terminalFontSize, theme } = useSettings((s) => s.settings);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({
      fontFamily: cssVar('--font-mono') || 'monospace',
      fontSize: terminalFontSize,
      scrollback,
      cursorBlink: true,
      allowProposedApi: true,
      theme: themeFromCss(),
      macOptionIsMeta: true,
      // Windows terminals run through ConPTY, which re-wraps lines itself on resize. Telling
      // xterm.js avoids double reflow that garbles full-screen TUIs (e.g. Claude Code).
      ...(window.agentbase.platform === 'win32'
        ? {
            windowsPty: {
              backend: 'conpty' as const,
              buildNumber: Number(window.agentbase.osVersion.split('.')[2]) || undefined,
            },
          }
        : {}),
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(
      new WebLinksAddon((_e, uri) => {
        if (/^https?:\/\//i.test(uri)) void invoke('shell:openExternal', { url: uri });
      }),
    );
    term.open(el);
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose()); // falls back to the DOM renderer
      term.loadAddon(webgl);
    } catch {
      /* WebGL unavailable: DOM renderer */
    }
    termRef.current = term;
    searchRef.current = search;

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.code === 'KeyF') {
        setSearchOpen(true);
        return false;
      }
      if (mod && e.shiftKey && e.code === 'KeyC') {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard.writeText(sel);
        return false;
      }
      if (mod && e.shiftKey && e.code === 'KeyV') {
        void navigator.clipboard.readText().then((t) => t && term.paste(t));
        return false;
      }
      // Ctrl/Cmd+digit is reserved for focusing sessions; Ctrl/Cmd+K for the palette.
      if (mod && !e.shiftKey && (/^Digit[1-9]$/.test(e.code) || e.code === 'KeyK')) return false;
      return true;
    });

    const input = term.onData((data) => void invoke('pty:write', { id: sessionId, data }).catch(() => undefined));
    const sel = term.onSelectionChange(() => onSelection?.(term.getSelection()));

    let seed: { run: number; end: number } | null = null;
    const early: { run: number; offset: number; data: string }[] = [];
    const unsub = subscribeTerminal(sessionId, (chunk) => {
      if (!seed) return void early.push(chunk);
      if (chunk.run !== seed.run) seed = { run: chunk.run, end: 0 };
      const fresh = unseen(seed, chunk);
      if (fresh) term.write(fresh);
      seed.end = Math.max(seed.end, chunk.offset + chunk.data.length);
    });
    void invoke('pty:scrollback', { id: sessionId })
      .then((sb) => {
        term.write(sb.data);
        seed = { run: sb.run, end: sb.end };
        for (const c of early.splice(0)) {
          if (c.run !== seed.run) seed = { run: c.run, end: 0 };
          const fresh = unseen(seed, c);
          if (fresh) term.write(fresh);
          seed.end = Math.max(seed.end, c.offset + c.data.length);
        }
      })
      .catch(() => (seed = { run: 0, end: 0 }));

    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const doFit = () => {
      if (!el.offsetWidth || !el.offsetHeight) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(
        () => void invoke('pty:resize', { id: sessionId, cols: term.cols, rows: term.rows }).catch(() => undefined),
        60,
      );
    };
    const ro = new ResizeObserver(doFit);
    ro.observe(el);
    requestAnimationFrame(doFit);

    terminalHandles.set(sessionId, {
      focus: () => term.focus(),
      getSelection: () => term.getSelection(),
      paste: (t) => term.paste(t),
      findNext: (q) => search.findNext(q),
    });

    return () => {
      terminalHandles.delete(sessionId);
      ro.disconnect();
      clearTimeout(resizeTimer);
      unsub();
      input.dispose();
      sel.dispose();
      term.dispose();
      termRef.current = null;
    };
    // Re-create when appearance settings change (rare); output is restored from scrollback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, scrollback, terminalFontSize, theme]);

  return (
    <div className="relative min-h-0 flex-1 bg-term">
      <div ref={host} className="absolute inset-0 px-1.5 py-1" data-testid={`terminal-${sessionId}`} />
      {searchOpen && (
        <form
          className="absolute top-1.5 right-2 z-10 flex items-center gap-1 rounded-md border border-line-strong bg-elev px-1.5 py-1 shadow-lg"
          onSubmit={(e) => {
            e.preventDefault();
            searchRef.current?.findNext(query);
          }}
        >
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchOpen(false);
                termRef.current?.focus();
              }
              if (e.key === 'Enter' && e.shiftKey) {
                e.preventDefault();
                searchRef.current?.findPrevious(query);
              }
            }}
            placeholder="Find in terminal"
            aria-label="Find in terminal"
            className="w-44 bg-transparent text-[12px] outline-none"
          />
        </form>
      )}
    </div>
  );
}
