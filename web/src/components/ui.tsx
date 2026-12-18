// Generic building blocks: buttons, badges, dialogs, menus, tabs, and the loading / empty / error
// states every screen uses. Nothing here knows about accounts or drafts.
import {
  useEffect, useId, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref,
} from "react";
import { Link } from "react-router";
import { ApiError } from "../api";
import { isEditable } from "../lib/focus";
import { cx } from "../lib/format";
import type { QueryState } from "../lib/query";
import { Icon, type IconName } from "./Icon";

// ---------------------------------------------------------------- buttons
type Variant = "primary" | "secondary" | "ghost" | "danger";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: "sm" | "md";
  icon?: IconName;
  busy?: boolean;
}

export function Button({ variant = "secondary", size = "md", icon, busy, children, className, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cx("btn", `btn--${variant}`, size === "sm" && "btn--sm", className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy ? <span className="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={size === "sm" ? 15 : 17} /> : null}
      <span>{children}</span>
    </button>
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  icon: IconName;
  size?: number;
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({ label, icon, size = 18, className, ...rest }: IconButtonProps) {
  return (
    <button type="button" {...rest} className={cx("icon-btn", className)} aria-label={label} title={label}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function LinkButton({ to, variant = "secondary", size = "md", icon, children }: {
  to: string; variant?: Variant; size?: "sm" | "md"; icon?: IconName; children: ReactNode;
}) {
  return (
    <Link to={to} className={cx("btn", `btn--${variant}`, size === "sm" && "btn--sm")}>
      {icon ? <Icon name={icon} size={size === "sm" ? 15 : 17} /> : null}
      <span>{children}</span>
    </Link>
  );
}

// ---------------------------------------------------------------- badges
export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

export function Badge({ tone = "neutral", icon, children }: { tone?: Tone; icon?: IconName; children: ReactNode }) {
  return (
    <span className={cx("badge", `badge--${tone}`)}>
      {icon ? <Icon name={icon} size={13} /> : null}
      {children}
    </span>
  );
}

// ---------------------------------------------------------------- layout pieces
export function Card({ title, action, children, className, flush, id }: {
  title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; flush?: boolean; id?: string;
}) {
  const headingId = useId();
  return (
    <section className={cx("card", flush && "card--flush", className)} aria-labelledby={title ? headingId : undefined} id={id}>
      {title ? (
        <header className="card__head">
          <h2 className="card__title" id={headingId}>{title}</h2>
          {action ? <div className="card__action">{action}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** The page's h1. Takes focus when the page appears, so keyboard and screen-reader users land on
 * the new content after a navigation, and the browser tab shows where they are. Focus moves before
 * the page is painted: a key pressed the moment it shows must not land on what was there before.
 * It never moves out of a field: when a page finishes loading while someone is typing in the search
 * box or to the assistant, the caret stays put and the rest of the sentence stays text. */
export function PageHeader({ title, docTitle, subtitle, actions, back }: {
  title: string; docTitle?: string; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string };
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  const tabTitle = docTitle ?? title;
  useEffect(() => {
    document.title = `${tabTitle} · Relationship Copilot`;
  }, [tabTitle]);
  useLayoutEffect(() => {
    if (isEditable(document.activeElement)) return;
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <header className="page-head">
      <div className="page-head__text">
        {back ? (
          <Link to={back.to} className="page-head__back">
            <Icon name="chevron-left" size={15} />
            {back.label}
          </Link>
        ) : null}
        <h1 ref={ref} tabIndex={-1}>{title}</h1>
        {subtitle ? <p className="page-head__sub">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-head__actions">{actions}</div> : null}
    </header>
  );
}

// ---------------------------------------------------------------- states
export function Skeleton({ lines = 3, block }: { lines?: number; block?: boolean }) {
  return (
    <div className="skeleton" role="status" aria-label="Loading">
      {block ? <div className="skeleton__block" /> : null}
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skeleton__line" style={{ width: `${92 - ((i * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

export function PageSkeleton() {
  return (
    <div className="stack" aria-busy="true">
      <div className="card"><Skeleton lines={2} /></div>
      <div className="card"><Skeleton lines={5} block /></div>
    </div>
  );
}

export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const status = error instanceof ApiError ? error.status : -1;
  const title =
    status === 404 ? "Not found" : status === 403 ? "No access" : status === 0 ? "Can't reach the server" : "Something went wrong";
  const text = error instanceof Error ? error.message : "Something unexpected happened.";
  return (
    <div className={cx("state", "state--error", compact && "state--compact")} role="alert">
      <Icon name={status === 404 ? "search" : "alert"} size={compact ? 18 : 26} />
      <div>
        <p className="state__title">{title}</p>
        <p className="state__text">{text}</p>
        {onRetry && status !== 404 && status !== 403 ? (
          <Button size="sm" icon="refresh" onClick={onRetry}>Try again</Button>
        ) : null}
      </div>
    </div>
  );
}

export function EmptyState({ icon = "inbox", title, text, action }: {
  icon?: IconName; title: string; text?: ReactNode; action?: ReactNode;
}) {
  return (
    <div className="state">
      <Icon name={icon} size={26} />
      <div>
        <p className="state__title">{title}</p>
        {text ? <p className="state__text">{text}</p> : null}
        {action}
      </div>
    </div>
  );
}

/** Renders a query: a skeleton first, an error with retry if it failed, the data otherwise. While
 * refetching, the previous render stays on screen (dimmed) instead of flashing a skeleton. */
export function QueryView<T>({ query, children, skeleton, compact }: {
  query: QueryState<T> & { reload: () => void };
  children: (data: T) => ReactNode;
  skeleton?: ReactNode;
  compact?: boolean;
}) {
  if (query.data === undefined) {
    if (query.error) return <ErrorState error={query.error} onRetry={query.reload} compact={compact} />;
    return <>{skeleton ?? <Skeleton lines={4} />}</>;
  }
  return (
    <div className={cx("query", query.refreshing && "query--refreshing")} aria-busy={query.refreshing || undefined}>
      {query.error ? (
        <div className="banner banner--warning" role="status">
          <Icon name="alert" size={16} />
          <span>Showing the last loaded data. {query.error.message}</span>
          <Button size="sm" variant="ghost" onClick={query.reload}>Retry</Button>
        </div>
      ) : null}
      {children(query.data)}
    </div>
  );
}

export function Banner({ tone = "info", icon, children, actions }: {
  tone?: "info" | "warning" | "danger" | "success"; icon?: IconName; children: ReactNode; actions?: ReactNode;
}) {
  return (
    <div className={cx("banner", `banner--${tone}`)} role={tone === "danger" || tone === "warning" ? "alert" : "status"}>
      <Icon name={icon ?? (tone === "info" ? "info" : tone === "success" ? "check-circle" : "alert")} size={16} />
      <div className="banner__body">{children}</div>
      {actions ? <div className="banner__actions">{actions}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- dialog
/** A modal built on the native <dialog>: the browser provides the focus trap, Esc handling,
 * inert background and focus restoration. */
export function Dialog({ open, onClose, title, children, footer, size = "md", dismissable = true }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode;
  size?: "sm" | "md" | "lg"; dismissable?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={cx("dialog", `dialog--${size}`)}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault(); // Esc: close through our own state so parent and dialog never disagree
        if (dismissable) onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current && dismissable) onClose(); // a click on the backdrop
      }}
    >
      {open ? (
        <div className="dialog__panel">
          <header className="dialog__head">
            <h2 id={titleId}>{title}</h2>
            {dismissable ? <IconButton label="Close" icon="x" onClick={onClose} /> : null}
          </header>
          <div className="dialog__body">{children}</div>
          {footer ? <footer className="dialog__foot">{footer}</footer> : null}
        </div>
      ) : null}
    </dialog>
  );
}

export function ConfirmDialog({ open, title, children, confirmLabel, tone = "primary", busy, error, onConfirm, onCancel }: {
  open: boolean; title: string; children: ReactNode; confirmLabel: string; tone?: "primary" | "danger";
  busy?: boolean; error?: string | null; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onCancel}
      title={title}
      size="sm"
      footer={
        <>
          <Button onClick={onCancel} disabled={busy} data-autofocus>Cancel</Button>
          <Button variant={tone} onClick={onConfirm} busy={busy}>{confirmLabel}</Button>
        </>
      }
    >
      {children}
      {error ? <Banner tone="danger">{error}</Banner> : null}
    </Dialog>
  );
}

// ---------------------------------------------------------------- menu (button + popup list)
export interface MenuItem {
  label: string;
  icon?: IconName;
  onSelect: () => void;
  danger?: boolean;
}

export function Menu({ label, icon, items, variant = "ghost", size = "sm", iconOnly, align = "end" }: {
  label: string; icon?: IconName; items: MenuItem[]; variant?: Variant; size?: "sm" | "md"; iconOnly?: boolean;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    wrap.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const nodes = [...(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = nodes.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      nodes[(at + 1) % nodes.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      nodes[(at - 1 + nodes.length) % nodes.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      nodes[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      nodes[nodes.length - 1]?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="menu" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className={iconOnly ? "icon-btn" : cx("btn", `btn--${variant}`, size === "sm" && "btn--sm")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={iconOnly ? label : undefined}
        title={iconOnly ? label : undefined}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {icon ? <Icon name={icon} size={iconOnly ? 18 : 15} /> : null}
        {iconOnly ? null : <span>{label}</span>}
        {iconOnly ? null : <Icon name="chevron-down" size={13} />}
      </button>
      {open ? (
        <div className={cx("menu__list", `menu__list--${align}`)} role="menu" id={menuId} aria-label={label} onKeyDown={onKey}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={cx("menu__item", it.danger && "menu__item--danger")}
              onClick={() => {
                close();
                it.onSelect();
              }}
            >
              {it.icon ? <Icon name={it.icon} size={15} /> : null}
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- tabs
export interface TabDef {
  id: string;
  label: string;
  count?: number;
}

/** Tab list with roving focus (arrow keys move, Home/End jump). The panel is rendered by the caller
 * with id `panel-<tab id>`. */
export function Tabs({ tabs, active, onChange, label }: {
  tabs: TabDef[]; active: string; onChange: (id: string) => void; label: string;
}) {
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === active);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next]!.id);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={t.id === active}
          aria-controls={`panel-${t.id}`}
          tabIndex={t.id === active ? 0 : -1}
          className={cx("tab", t.id === active && "tab--active")}
          onClick={() => onChange(t.id)}
        >
          {t.label}
          {t.count !== undefined ? <span className="tab__count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} tabIndex={0} className="tabpanel">
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- form field
export function Field({ label, hint, error, children }: {
  label: string; hint?: ReactNode; error?: string | null;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : "", error ? `${id}-err` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cx("field", error && "field--error")}>
      <label htmlFor={id} className="field__label">{label}</label>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {hint ? <p className="field__hint" id={`${id}-hint`}>{hint}</p> : null}
      {error ? <p className="field__error" id={`${id}-err`} role="alert">{error}</p> : null}
    </div>
  );
}

export function DefList({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="deflist">
      {items.map(([k, v]) => (
        <div key={k} className="deflist__row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
