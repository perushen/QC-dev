import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../api";
import { Icon } from "../components/Icon";
import { BrandMark } from "../components/Shell";
import { Button, Field } from "../components/ui";
import { useSession } from "../store/session";

export function LoginPage() {
  const session = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ username?: string; password?: string }>({});
  const [failures, setFailures] = useState(0);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = "Sign in · Relationship Copilot";
  }, []);

  // Move to the message once it is on the page (after every failed attempt, even when the wording
  // is the same as last time), so that it is read out and the next Tab continues from it.
  useEffect(() => {
    if (failures) errorRef.current?.focus();
  }, [failures]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const missing = {
      username: username.trim() ? undefined : "Enter your work email.",
      password: password ? undefined : "Enter your password.",
    };
    setFieldErrors(missing);
    if (missing.username || missing.password) return;
    setBusy(true);
    setError(null);
    try {
      await session.login(username.trim(), password);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : -1;
      setError(
        status === 401 ? "That email and password don't match. Check them and try again."
        : status === 429 ? (err as ApiError).message
        : status === 0 ? "Can't reach the server. Check your connection and try again."
        : "Sign-in is unavailable right now. Try again in a moment.",
      );
      setPassword("");
      setFailures((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <section className="login__aside" aria-label="About Relationship Copilot">
        <div className="login__brand">
          <BrandMark size={36} />
          <span>Relationship Copilot</span>
        </div>
        <h2 className="login__headline">Walk into every client meeting prepared.</h2>
        <ul className="login__points">
          <li><Icon name="file" size={18} /><span><strong>Briefs that show their sources.</strong> Every point links to the record it came from; gaps are listed, never guessed.</span></li>
          <li><Icon name="mail" size={18} /><span><strong>Follow-ups drafted, never sent.</strong> Nothing leaves without your review and explicit approval.</span></li>
          <li><Icon name="shield" size={18} /><span><strong>Your accounts only.</strong> Access follows CRM ownership, and every action is recorded.</span></li>
        </ul>
      </section>

      <main className="login__main">
        <form className="login__card" onSubmit={(e) => void submit(e)} noValidate>
          <div className="login__brand login__brand--small">
            <BrandMark size={30} />
            <span>Relationship Copilot</span>
          </div>
          <h1>Sign in</h1>
          <p className="muted">Use your work email and password.</p>

          {error ? (
            <div className="banner banner--danger" role="alert" tabIndex={-1} ref={errorRef}>
              <Icon name="alert" size={16} />
              <div className="banner__body">{error}</div>
            </div>
          ) : null}

          <Field label="Work email" error={fieldErrors.username}>
            {(p) => (
              <input
                {...p}
                className="input"
                type="email"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            )}
          </Field>
          <Field label="Password" error={fieldErrors.password}>
            {(p) => (
              <div className="input-group">
                <input
                  {...p}
                  className="input"
                  type={show ? "text" : "password"}
                  name="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button type="button" className="input-group__btn" aria-pressed={show} onClick={() => setShow((v) => !v)}>
                  {show ? "Hide" : "Show"}<span className="sr-only"> password</span>
                </button>
              </div>
            )}
          </Field>
          <Button variant="primary" type="submit" busy={busy} className="login__submit">Sign in</Button>
          <p className="login__foot">
            <Icon name="lock" size={14} />
            <span>Sessions end automatically. Repeated failed attempts lock sign-in for a few minutes.</span>
          </p>
        </form>
      </main>
    </div>
  );
}
