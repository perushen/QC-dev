// Screens that are not a section of the app: start-up states, errors, and the Assistant route marker.
import { useEffect, type ReactNode } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";
import { BrandMark } from "../components/Shell";
import { Button, EmptyState, ErrorState, LinkButton, PageHeader } from "../components/ui";
import { useSession } from "../store/session";

function Splash({ children }: { children: ReactNode }) {
  return (
    <main className="splash">
      <BrandMark size={40} />
      {children}
    </main>
  );
}

export function LoadingScreen() {
  return (
    <Splash>
      <p role="status" className="splash__status">
        <span className="spinner" aria-hidden="true" />
        Loading your workspace
      </p>
    </Splash>
  );
}

export function UnreachableScreen() {
  const { retry } = useSession();
  useEffect(() => {
    document.title = "Can't reach the server · Relationship Copilot";
  }, []);
  return (
    <Splash>
      <div role="alert">
        <h1>Can't reach the server</h1>
        <p className="muted">Check your connection, then try again.</p>
      </div>
      <Button variant="primary" icon="refresh" onClick={retry}>Try again</Button>
    </Splash>
  );
}

/** Last line of defence: something threw outside any page (the frame itself failed to render). */
export function AppError() {
  const error = useRouteError();
  useEffect(() => {
    document.title = "Something went wrong · Relationship Copilot";
    console.error(error);
  }, [error]);
  return (
    <Splash>
      <div role="alert">
        <h1>Something went wrong</h1>
        <p className="muted">The app hit an unexpected problem. Reloading usually fixes it. Anything you had saved is safe.</p>
      </div>
      <Button variant="primary" icon="refresh" onClick={() => window.location.assign("/")}>Reload the app</Button>
    </Splash>
  );
}

/** A page threw while rendering. The frame stays, so the user can move on or try again. */
export function PageError() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  useEffect(() => {
    if (!notFound) console.error(error);
  }, [error, notFound]);
  if (notFound) return <NotFoundPage />;
  return (
    <>
      <PageHeader title="Something went wrong" />
      <div className="card">
        <ErrorState
          error={new Error("This screen hit an unexpected problem. Anything you had saved is safe.")}
          onRetry={() => window.location.reload()}
        />
      </div>
    </>
  );
}

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page not found" />
      <div className="card">
        <EmptyState
          icon="search"
          title="There is nothing at this address"
          text="The link may be out of date, or the address may have been mistyped."
          action={<LinkButton to="/" variant="primary">Go to Home</LinkButton>}
        />
      </div>
    </>
  );
}

/** The Assistant page's content is the assistant panel itself, which the frame keeps mounted so the
 * conversation survives moving between pages. This route only names the page. */
export function AssistantRoute() {
  useEffect(() => {
    document.title = "Assistant · Relationship Copilot";
  }, []);
  return null;
}
