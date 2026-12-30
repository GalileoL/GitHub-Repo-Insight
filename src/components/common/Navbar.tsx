import { useState, useRef, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import { useAuthStore } from '../../store/auth';
import { useThemeStore, type ThemeMode } from '../../store/theme';
import { endSession } from '../../utils/private-storage';
import { Logo } from './Logo';

const THEMES: { value: ThemeMode; label: string; icon: LucideIcon }[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

function ThemeMenu() {
  const { mode, setMode } = useThemeStore();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const TriggerIcon = THEMES.find((t) => t.value === mode)?.icon ?? Monitor;

  useEffect(() => {
    if (!open) return;
    const handlePointer = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape also stops a streaming answer, which listens on window.
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={menuRef}>
      <button
        ref={triggerRef}
        onClick={() => setOpen(!open)}
        className="flex size-9 items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary"
        aria-label="Theme"
        aria-expanded={open}
      >
        <TriggerIcon className="size-[18px]" strokeWidth={1.5} />
      </button>
      {open && (
        <div className="panel absolute right-0 z-50 mt-1 w-36 p-1 shadow-[0_8px_24px_rgb(0_0_0/12%)]">
          {THEMES.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              onClick={() => { setMode(value); setOpen(false); triggerRef.current?.focus(); }}
              aria-pressed={mode === value}
              className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-sm transition-colors ${
                mode === value
                  ? 'bg-bg-elevated text-text-primary'
                  : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
              }`}
            >
              <Icon className="size-4" strokeWidth={1.5} />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Navbar() {
  const { user } = useAuthStore();
  const { pathname, search } = useLocation();

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout network errors; clear local data regardless.
    }
    endSession();
  };

  const returnTo = encodeURIComponent(pathname + search);

  return (
    <nav className="sticky top-0 z-50 border-b border-border-default bg-bg-primary">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link to="/" className="flex items-center gap-2 rounded-lg">
          <Logo />
          <span className="text-base font-medium whitespace-nowrap text-text-primary">Repo Insight</span>
        </Link>

        <div className="flex items-center gap-2">
          <ThemeMenu />
          {user ? (
            <>
              <div className="flex items-center gap-2 px-1">
                <img src={user.avatar_url} alt="" className="size-6 rounded-md" />
                <span className="text-sm text-text-secondary max-sm:sr-only">{user.login}</span>
              </div>
              <button onClick={handleLogout} className="btn-quiet">
                Sign out
              </button>
            </>
          ) : (
            <a href={`/api/auth/start?returnTo=${returnTo}`} className="btn btn-secondary">
              <span>Sign in<span className="max-sm:sr-only"> with GitHub</span></span>
            </a>
          )}
        </div>
      </div>
    </nav>
  );
}
