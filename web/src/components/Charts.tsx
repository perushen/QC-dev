// Figures for the dashboard and Analytics. The forms follow one rule: plot what the data is.
// A single number is a stat tile, a ratio is a meter, a whole split into parts is a segmented bar
// beside its figures, and a comparison across named things is a set of thin bars on one baseline.
// Every chart has a table view, every value is readable without hovering, and colour never carries
// meaning alone (bars are labelled; severity colours always come with an icon and a word).
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../lib/format";
import { Icon, type IconName } from "./Icon";

// ---------------------------------------------------------------- stat tile
export function StatTile({ label, value, sub, to, tone }: {
  label: string; value: ReactNode; sub?: ReactNode; to?: string; tone?: "attention";
}) {
  const body = (
    <>
      <span className="stat__label">{label}</span>
      <span className="stat__value">{value}</span>
      {sub ? <span className="stat__sub">{sub}</span> : null}
    </>
  );
  const cls = cx("stat", tone === "attention" && "stat--attention", to && "stat--link");
  return to ? <Link to={to} className={cls}>{body}</Link> : <div className={cls}>{body}</div>;
}

// ---------------------------------------------------------------- chart frame with a table twin
export interface TableView {
  columns: string[];
  rows: (string | number)[][];
}

export function ChartFigure({ title, subtitle, table, children, empty }: {
  title: string; subtitle?: ReactNode; table: TableView; children: ReactNode; empty?: string | false;
}) {
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  return (
    <figure className="chart" aria-labelledby={id}>
      <figcaption className="chart__head">
        <div>
          <h3 className="chart__title" id={id}>{title}</h3>
          {subtitle ? <p className="chart__sub">{subtitle}</p> : null}
        </div>
        {empty ? null : (
          <button type="button" className="chart__toggle" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
            <Icon name={asTable ? "chart" : "table"} size={14} />
            {asTable ? "Show chart" : "Show table"}
          </button>
        )}
      </figcaption>
      {empty ? (
        <p className="chart__empty">{empty}</p>
      ) : asTable ? (
        <div className="table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>{table.columns.map((c, i) => <th key={c} scope="col" className={i ? "num" : undefined}>{c}</th>)}</tr>
            </thead>
            <tbody>
              {table.rows.map((r) => (
                <tr key={String(r[0])}>
                  {r.map((cell, i) => (i === 0 ? <th key={i} scope="row">{cell}</th> : <td key={i} className="num">{cell}</td>))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        children
      )}
    </figure>
  );
}

// ---------------------------------------------------------------- thin horizontal bars
export interface BarRow {
  key: string;
  label: string;
  /** null = nothing to plot for this row (shown as text, never as a zero-length bar). */
  value: number | null;
  valueText?: string;
  note?: string;
  to?: string;
  icon?: IconName;
  /** A CSS colour for rows whose colour is a severity (status) rather than the series hue. */
  color?: string;
}

/** One bar per named row on a shared zero baseline, the value printed at each bar's tip. An optional
 * reference line marks a threshold across the whole plot and is named where it ends. */
export function BarList({ rows, reference, nullText = "No data", max: fixedMax }: {
  rows: BarRow[]; reference?: { value: number; label: string }; nullText?: string; max?: number;
}) {
  const peak = Math.max(1, fixedMax ?? 0, reference?.value ?? 0, ...rows.map((r) => r.value ?? 0));
  const scale = (v: number) => Math.max(0, Math.min(1, v / peak));
  return (
    <div className={cx("bars", reference && "bars--ref")}>
      {reference ? (
        <div
          className={cx("bars__ref", scale(reference.value) > 0.55 && "bars__ref--flip")}
          style={{ "--at": scale(reference.value) } as CSSProperties}
          aria-hidden="true"
        >
          <span className="bars__ref-label">{reference.label}</span>
        </div>
      ) : null}
      <ul className="bars__rows">
        {rows.map((r) => {
          const text = r.value === null ? nullText : (r.valueText ?? String(r.value));
          const name = (
            <>
              {r.icon ? <Icon name={r.icon} size={14} /> : null}
              <span>{r.label}</span>
            </>
          );
          return (
            // Rows without a link are focusable themselves, so the hover detail is reachable by keyboard.
            <li key={r.key} className="bar" tabIndex={r.to ? undefined : 0}>
              <span className="bar__label">{r.to ? <Link to={r.to}>{name}</Link> : name}</span>
              <span className="bar__track">
                {r.value === null ? null : (
                  <span
                    className="bar__fill"
                    style={{ "--w": scale(r.value), ...(r.color ? { background: r.color } : null) } as CSSProperties}
                  />
                )}
                <span className={cx("bar__value", r.value === null && "bar__value--none")}>{text}</span>
              </span>
              {r.note ? <span className="sr-only">{r.note}</span> : null}
              <span className="bar__tip" aria-hidden="true">
                <strong>{text}</strong> {r.label}
                {r.note ? <em>{r.note}</em> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- one whole, split into parts
export interface Part {
  key: string;
  label: string;
  value: number;
  /** CSS colour (a categorical series token). */
  color: string;
}

/** A thin segmented bar above the list that gives each part's name, amount and share. The list is
 * the legend: each row carries the swatch for its segment. */
export function PartsBar({ parts, unit }: { parts: Part[]; unit: string }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  const share = (v: number) => (total ? Math.round((v / total) * 100) : 0);
  const summary = parts.map((p) => `${p.label} ${p.value} (${share(p.value)}%)`).join(", ");
  return (
    <div className="parts">
      <div className="parts__bar" role="img" aria-label={`${total} ${unit}: ${summary}`}>
        {parts.filter((p) => p.value > 0).map((p) => (
          <span key={p.key} className="parts__seg" style={{ flexGrow: p.value, background: p.color }} title={`${p.label}: ${p.value} (${share(p.value)}%)`} />
        ))}
      </div>
      <ul className="parts__list">
        {parts.map((p) => (
          <li key={p.key}>
            <span className="swatch" style={{ background: p.color }} aria-hidden="true" />
            <span className="parts__name">{p.label}</span>
            <span className="parts__num">{p.value}</span>
            <span className="parts__share">{share(p.value)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- meter (one ratio against its whole)
export function Meter({ value, max, label, text }: { value: number; max: number; label: string; text: string }) {
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <div className="meter">
      <div className="meter__head">
        <span className="meter__label">{label}</span>
        <span className="meter__text">{text}</span>
      </div>
      <div className="meter__track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={text}>
        <span className="meter__fill" style={{ width: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}
