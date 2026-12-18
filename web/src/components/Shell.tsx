// The application frame: navigation, top bar, global search, the assistant panel, and the pieces
// that protect the user's work (session warnings, re-authentication, unsaved-changes prompts).
import {
  useEffect, useId, useLayoutEffect, useRef, useState,
  type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject,
} from "react";
import { NavLink, Outlet, ScrollRestoration, useBlocker, useLocation, useNavigate } from "react-router";
import { ApiError, messageOf } from "../api";
import { isEditable } from "../lib/focus";
import { cx, fmtDate, humanize, initials } from "../lib/format";
import { NARROW, OVERLAY, useMedia } from "../lib/media";
import { useQuery } from "../lib/query";
import { useAssistant } from "../store/assistant";
import { useMe, useSession } from "../store/session";
import { useToast } from "../store/toast";
import { unsavedPageWork, useUnsaved } from "../store/unsaved";
import type { Dashboard, SearchHit } from "../types";
import { AssistantPanel } from "./Assistant";
import { Icon, type IconName } from "./Icon";
import { Banner, Button, ConfirmDialog, Dialog, Field, IconButton, Menu } from "./ui";

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  key: string; // second key of the "g" shortcut
}

export const NAV: NavItem[] = [
  { to: "/", label: "Home", icon: "home", key: "h" },
  { to: "/accounts", label: "Accounts", icon: "building", key: "a" },
  { to: "/briefs", label: "Briefs", icon: "file", key: "b" },
  { to: "/drafts", label: "Drafts", icon: "mail", key: "d" },
  { to: "/tasks", label: "Tasks", icon: "tasks", key: "t" },
  { to: "/assistant", label: "Assistant", icon: "sparkle", key: "i" },
  { to: "/analytics", label: "Analytics", icon: "chart", key: "n" },
  { to: "/settings", label: "Settings", icon: "sliders", key: "s" },
];

const ROLE_LABEL = { rm: "Relationship manager", admin: "Team lead · administrator" } as const;

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" fill="var(--brand-mark)" />
      <path d="M9 21.5V10.5h6.2a3.6 3.6 0 0 1 1.3 6.96L19.2 21.5" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="22.6" cy="11.4" r="2" fill="#9dc8f7" />
    </svg>
  );
}

// ---------------------------------------------------------------- global search
const HIT_ICON: Record<SearchHit["kind"], IconName> = {
  account: "building", contact: "user", deal: "trending", document: "file", task: "tasks", draft: "mail",
};

function GlobalSearch({ inputRef }: { inputRef: RefObject<HTMLInputElement | null> }) {
  const navigate = useNavigate();
  const listId = useId();
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const t = window.setTimeout(() => setTerm(text.trim()), 180);
    return () => window.clearTimeout(t);
  }, [text]);

  const q = useQuery<SearchHit[]>(term.length >= 2 ? `/search?q=${encodeURIComponent(term)}` : null);
  const hits = term.length >= 2 ? (q.data ?? []) : [];
  const showList = open && term.length >= 2;

  useEffect(() => setActive(0), [term]);

  const go = (hit: SearchHit) => {
    setOpen(false);
    setText("");
    inputRef.current?.blur();
    navigate(hit.kind === "draft" ? `/drafts/${hit.target}` : `/accounts/${hit.target}`);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (hits.length ? (i + 1) % hits.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (hits.length ? (i - 1 + hits.length) % hits.length : 0));
    } else if (e.key === "Enter") {
      const hit = hits[active];
      if (showList && hit) {
        e.preventDefault();
        go(hit);
      }
    } else if (e.key === "Escape") {
      if (text) setText("");
      else inputRef.current?.blur();
      setOpen(false);
    }
  };

  return (
    <div className="search" role="search">
      <Icon name="search" size={16} className="search__icon" />
      <input
        ref={inputRef}
        className="search__input"
        type="text"
        role="combobox"
        aria-label="Search accounts, contacts, documents and drafts"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && hits[active] ? `${listId}-${active}` : undefined}
        placeholder="Search accounts, people, documents, drafts"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <kbd className="search__kbd" aria-hidden="true">/</kbd>
      <div className="search__list" id={listId} role="listbox" aria-label="Search results" hidden={!showList}>
        {showList && q.loading ? <p className="search__note">Searching…</p> : null}
        {showList && q.error ? <p className="search__note">Search is unavailable. {q.error.message}</p> : null}
        {showList && !q.loading && !q.error && hits.length === 0 ? (
          <p className="search__note">Nothing in your accounts matches “{term}”.</p>
        ) : null}
        {hits.map((h, i) => (
          <div
            key={`${h.kind}-${h.target}-${h.title}`}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            className={cx("search__hit", i === active && "search__hit--active")}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => {
              e.preventDefault(); // keep focus in the box until the navigation happens
              go(h);
            }}
          >
            <Icon name={HIT_ICON[h.kind]} size={15} />
            <span className="search__title">{h.title}</span>
            <span className="search__sub">{humanize(h.kind)} · {h.subtitle}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- session: warning and re-authentication
function useCountdown(until: number | null, running: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [running]);
  const left = Math.max(0, Math.round(((until ?? now) - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

function SessionDialogs() {
  const session = useSession();
  const me = useMe();
  const toast = useToast();
  const unsaved = useUnsaved();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const warning = session.status === "authenticated" && session.warning;
  const expired = session.status === "expired";
  const left = useCountdown(session.expiresAt, warning);

  const stay = async () => {
    setBusy(true);
    setError(null);
    try {
      await session.extend();
      toast({ tone: "success", text: "You are still signed in." });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const signIn = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError("Enter your password.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await session.login(me.username, password);
      setPassword("");
      toast({ tone: "success", text: "Signed in again. You can carry on where you left off." });
    } catch (err) {
      // A refused sign-in here means the password was wrong; the general wording for a refused
      // request ("your session has ended") would only repeat what this dialog already says.
      const wrongPassword = err instanceof ApiError && err.status === 401;
      setError(wrongPassword ? "That password doesn't match. Try again." : messageOf(err));
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open={warning}
        onClose={() => undefined}
        dismissable={false}
        title="Your session is about to end"
        size="sm"
        footer={
          <>
            <Button onClick={() => void session.logout()} disabled={busy}>Sign out</Button>
            <Button variant="primary" busy={busy} onClick={() => void stay()} data-autofocus>Stay signed in</Button>
          </>
        }
      >
        <p>
          For your security you will be signed out in <strong className="tabular">{left}</strong>.
          {unsaved.all.length ? " You have unsaved changes." : ""}
        </p>
        {error ? <Banner tone="danger">{error}</Banner> : null}
      </Dialog>

      <Dialog open={expired} onClose={() => undefined} dismissable={false} title="Sign in again to continue" size="sm">
        <form onSubmit={(e) => void signIn(e)} className="stack" data-testid="reauth">
          <p>
            Your session has ended.{" "}
            {unsaved.all.length
              ? "Your unsaved work is still on this page; sign in to save it."
              : "Sign in to carry on where you left off."}
          </p>
          <p className="muted">Signed in as <strong>{me.username}</strong></p>
          <Field label="Password" error={error}>
            {(p) => (
              <input
                {...p}
                className="input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                data-autofocus
              />
            )}
          </Field>
          <div className="dialog__actions">
            <Button onClick={() => void session.logout()} disabled={busy}>Sign out instead</Button>
            <Button variant="primary" type="submit" busy={busy}>Sign in</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

// ---------------------------------------------------------------- keyboard shortcuts
function ShortcutsDialog({ open, onClose, enabled }: { open: boolean; onClose: () => void; enabled: boolean }) {
  // Keys held together are joined with "+"; keys typed one after the other with "then".
  const rows: [string[], string, string?][] = [
    [["/"], "Search"],
    [["Ctrl", "K"], "Search (works while typing)", "+"],
    [["a"], "Open or close the assistant"],
    ...NAV.map((n): [string[], string, string] => [["g", n.key], `Go to ${n.label}`, "then"]),
    [["Ctrl", "S"], "Save the draft being edited", "+"],
    [["Enter"], "Send a message to the assistant"],
    [["Esc"], "Close a dialog, menu or panel"],
    [["?"], "Show this list"],
  ];
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts">
      {enabled ? null : (
        <Banner tone="info">Single-key shortcuts are switched off in Settings. Shortcuts with Ctrl, Enter and Esc still work.</Banner>
      )}
      <table className="table table--compact shortcuts">
        <tbody>
          {rows.map(([keys, what, join]) => (
            <tr key={what}>
              <th scope="row">{what}</th>
              <td>{keys.map((k, i) => <span key={k}>{i ? <span className="muted"> {join} </span> : null}<kbd>{k}</kbd></span>)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">On a Mac, use ⌘ in place of Ctrl. Everything can also be reached with Tab and Enter.</p>
    </Dialog>
  );
}

// ---------------------------------------------------------------- shell
export function Shell() {
  const me = useMe();
  const session = useSession();
  const assistant = useAssistant();
  const location = useLocation();
  const navigate = useNavigate();
  const [navOpen, setNavOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const counts = useQuery<Dashboard>("/dashboard").data?.counts;
  const onAssistantPage = location.pathname === "/assistant";
  const assistantVisible = onAssistantPage || assistant.open;

  useEffect(() => setNavOpen(false), [location.pathname]);
  // The drawer and the full-screen assistant exist only on a narrow screen. While one of them
  // covers the page, the page behind is inert, so focus and screen readers cannot wander into it.
  const narrow = useMedia(NARROW);
  useEffect(() => {
    if (!narrow) setNavOpen(false);
  }, [narrow]);
  const drawerOpen = narrow && navOpen;
  // Below the docking width the assistant floats over the page, and on a phone it covers the top bar
  // as well. Whatever it covers is inert, so focus never lands on something that cannot be seen.
  const sheetOpen = useMedia(OVERLAY) && assistant.open && !onAssistantPage;
  const fullScreen = narrow && sheetOpen;

  // On small screens the navigation is a drawer: opening it moves focus inside; closing it (Esc,
  // the close button, the scrim or choosing a page) hands focus back to the button that opened it.
  // That happens after the render, because the page behind is inert until the drawer is gone.
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const drawerWasOpen = useRef(false);
  const closeNav = () => setNavOpen(false);
  useEffect(() => {
    if (!drawerOpen) {
      if (drawerWasOpen.current) menuButton.current?.focus();
      drawerWasOpen.current = false;
      return;
    }
    drawerWasOpen.current = true;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNavOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  // Closing the assistant returns focus to its button when focus was inside the panel.
  const assistantButton = useRef<HTMLButtonElement>(null);
  const assistantWasOpen = useRef(false);
  useEffect(() => {
    if (assistantWasOpen.current && !assistant.open) {
      const active = document.activeElement;
      if (!active || active === document.body || active.closest("[data-testid='assistant']")) assistantButton.current?.focus();
    }
    assistantWasOpen.current = assistant.open;
  }, [assistant.open]);

  // Leaving a page that holds unsaved text asks first. (Closing the tab is covered separately.)
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    currentLocation.pathname !== nextLocation.pathname && unsavedPageWork().length > 0);
  const unsaved = useUnsaved();

  const { setOpen: setAssistantOpen, open: assistantOpen } = assistant;
  const shortcuts = me.prefs.shortcuts;
  // Before the first paint, not after it: once the top bar can be seen, "/" and Ctrl+K work.
  useLayoutEffect(() => {
    let gAt = -Infinity; // when "g" was last pressed: the next key within 1.2 s picks the section
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (!shortcuts || isEditable(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector("dialog[open]")) return; // never act behind a modal
      const key = e.key;
      if (Date.now() - gAt < 1200) {
        gAt = -Infinity;
        const item = NAV.find((n) => n.key === key);
        if (item) {
          e.preventDefault();
          navigate(item.to);
        }
        return;
      }
      if (key === "g") gAt = Date.now();
      else if (key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (key === "?") setHelpOpen(true);
      else if (key === "a" && !onAssistantPage) setAssistantOpen(!assistantOpen);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcuts, navigate, setAssistantOpen, assistantOpen, onAssistantPage]);

  const badge = (to: string): number | undefined =>
    to === "/drafts" ? counts?.pending_drafts : to === "/tasks" ? counts?.overdue_actions : undefined;

  return (
    <div className={cx("shell", drawerOpen && "shell--nav-open", assistantVisible && !onAssistantPage && "shell--assistant")}>
      <a className="skip" href={onAssistantPage || sheetOpen ? "#assistant-input" : "#main"} inert={drawerOpen}>
        {onAssistantPage || sheetOpen ? "Skip to the assistant" : "Skip to main content"}
      </a>

      <nav className="side" aria-label="Main">
        <div className="side__brand">
          <BrandMark />
          <span className="side__name">Relationship Copilot</span>
          <IconButton ref={closeButton} className="side__close" label="Close menu" icon="x" onClick={closeNav} />
        </div>
        <ul className="side__nav">
          {NAV.map((n) => {
            const count = badge(n.to);
            return (
              <li key={n.to}>
                <NavLink to={n.to} end={n.to === "/"} className={({ isActive }) => cx("side__link", isActive && "side__link--active")} title={n.label}>
                  <Icon name={n.icon} size={18} />
                  <span className="side__label">{n.label}</span>
                  {count ? (
                    <span className="side__count" aria-label={n.to === "/drafts" ? `${count} awaiting review` : `${count} overdue`}>{count}</span>
                  ) : null}
                </NavLink>
              </li>
            );
          })}
        </ul>
        <div className="side__foot">
          <p className="side__promise"><Icon name="shield" size={14} /> <span>Draft-only. Nothing is sent without your approval.</span></p>
        </div>
      </nav>
      {drawerOpen ? <div className="shell__scrim" onClick={() => setNavOpen(false)} aria-hidden="true" /> : null}

      <div className="shell__body" inert={drawerOpen}>
        <header className="top" inert={fullScreen}>
          <IconButton ref={menuButton} className="top__menu" label="Open menu" icon="menu" aria-expanded={drawerOpen} onClick={() => setNavOpen(true)} />
          <GlobalSearch inputRef={searchRef} />
          <div className="top__end">
            <span className="pill" title={me.clock_pinned ? "The demo data uses a fixed date so the examples stay meaningful." : "Dates are measured from now."}>
              <Icon name="calendar" size={14} />
              <span>As of {fmtDate(me.as_of)}{me.clock_pinned ? " · demo clock" : ""}</span>
            </span>
            {onAssistantPage ? null : (
              <button
                ref={assistantButton}
                type="button"
                className={cx("btn", "btn--secondary", "top__assistant", assistant.open && "btn--on")}
                aria-pressed={assistant.open}
                onClick={() => assistant.setOpen(!assistant.open)}
              >
                <Icon name="sparkle" size={16} />
                <span>Assistant</span>
              </button>
            )}
            <Menu
              label={`Account menu for ${me.name}`}
              iconOnly
              icon="user"
              items={[
                { label: "Settings", icon: "sliders", onSelect: () => navigate("/settings") },
                { label: "Keyboard shortcuts", icon: "keyboard", onSelect: () => setHelpOpen(true) },
                { label: "Sign out", icon: "logout", onSelect: () => void session.logout() },
              ]}
            />
            <div className="top__user">
              <span className="avatar" aria-hidden="true">{initials(me.name)}</span>
              <span className="top__who">
                <span className="top__name">{me.name}</span>
                <span className="top__role">{ROLE_LABEL[me.role]}</span>
              </span>
            </div>
          </div>
        </header>

        <div className="shell__content">
          <main id="main" className="main" tabIndex={-1} hidden={onAssistantPage} inert={sheetOpen}>
            <div className="main__inner">
              <Outlet />
            </div>
          </main>
          {sheetOpen ? <div className="shell__scrim shell__scrim--sheet" onClick={() => assistant.setOpen(false)} aria-hidden="true" /> : null}
          <AssistantPanel mode={onAssistantPage ? "page" : "panel"} visible={assistantVisible} />
        </div>
      </div>

      <ScrollRestoration />
      <SessionDialogs />
      <ShortcutsDialog open={helpOpen} onClose={() => setHelpOpen(false)} enabled={shortcuts} />
      <ConfirmDialog
        open={blocker.state === "blocked"}
        title="Leave without saving?"
        confirmLabel="Leave without saving"
        tone="danger"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      >
        <p>
          You have unsaved changes to {unsaved.page[0] ?? "this page"}. If you leave now they will be lost.
        </p>
      </ConfirmDialog>
    </div>
  );
}
