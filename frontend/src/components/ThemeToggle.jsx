import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
function readStoredTheme() {
    try {
        const val = localStorage.getItem('color-scheme');
        if (val === 'light' || val === 'dark')
            return val;
    }
    catch {
        // ignore storage errors
    }
    return 'system';
}
function applyThemeToMeta(pref) {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
        meta.content = pref === 'system' ? 'light dark' : pref;
    }
}
export function ThemeToggle() {
    const [pref, setPref] = useState(() => readStoredTheme());
    useEffect(() => {
        applyThemeToMeta(pref);
    }, [pref]);
    useEffect(() => {
        const onStorage = (e) => {
            if (e.key === 'color-scheme') {
                const next = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'system';
                setPref(next);
                applyThemeToMeta(next);
            }
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);
    const cycleTheme = () => {
        const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        const currentRendered = pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
        const target = currentRendered === 'dark' ? 'light' : 'dark';
        const systemRendered = systemDark ? 'dark' : 'light';
        if (target === systemRendered) {
            try {
                localStorage.removeItem('color-scheme');
            }
            catch {
                // ignore
            }
            setPref('system');
        }
        else {
            try {
                localStorage.setItem('color-scheme', target);
            }
            catch {
                // ignore
            }
            setPref(target);
        }
    };
    const label = pref === 'dark'
        ? 'Theme: Dark'
        : pref === 'light'
            ? 'Theme: Light'
            : 'Theme: System';
    return (<button type="button" className="btn btn-sm" onClick={cycleTheme} aria-label={`${label}. Switch color theme`}>
      {pref === 'dark' && <Moon size={15} aria-hidden="true"/>}
      {pref === 'light' && <Sun size={15} aria-hidden="true"/>}
      {pref === 'system' && <Monitor size={15} aria-hidden="true"/>}
      <span>{label}</span>
    </button>);
}
