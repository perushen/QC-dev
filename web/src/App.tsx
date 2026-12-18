// Routes and the sign-in gate. Everything except /login renders inside the frame, and only for a
// signed-in user; the server enforces the same rule on every /api request, so this gate is for
// experience, not protection.
import { createBrowserRouter, Navigate, useLocation } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Shell } from "./components/Shell";
import { AccountPage, AccountsPage } from "./pages/Accounts";
import { AnalyticsPage } from "./pages/Analytics";
import { BriefPage, BriefsPage } from "./pages/Briefs";
import { DraftPage, DraftsPage } from "./pages/Drafts";
import { HomePage } from "./pages/Home";
import { LoginPage } from "./pages/Login";
import { AppError, AssistantRoute, LoadingScreen, NotFoundPage, PageError, UnreachableScreen } from "./pages/Misc";
import { SettingsPage } from "./pages/Settings";
import { TasksPage } from "./pages/Tasks";
import { AssistantProvider } from "./store/assistant";
import { SessionProvider, useSession } from "./store/session";
import { SourceProvider } from "./store/source";
import { ToastProvider } from "./store/toast";

/** Where to go after signing in: only ever a path inside this app. */
export function returnPath(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  const ok = typeof from === "string" && from.startsWith("/") && !from.startsWith("//") && !from.startsWith("/login");
  return ok ? from : "/";
}

function Protected() {
  const { status } = useSession();
  const location = useLocation();
  if (status === "loading") return <LoadingScreen />;
  if (status === "unreachable") return <UnreachableScreen />;
  if (status === "anonymous") {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  // "expired" keeps the frame mounted behind a sign-in dialog, so unsaved text survives re-authentication.
  return (
    <ToastProvider>
      <SourceProvider>
        <AssistantProvider>
          <Shell />
        </AssistantProvider>
      </SourceProvider>
    </ToastProvider>
  );
}

function LoginRoute() {
  const { status } = useSession();
  const location = useLocation();
  if (status === "loading") return <LoadingScreen />;
  if (status === "unreachable") return <UnreachableScreen />;
  if (status !== "anonymous") return <Navigate to={returnPath(location.state)} replace />;
  return <LoginPage />;
}

const router = createBrowserRouter([
  { path: "/login", element: <LoginRoute />, errorElement: <AppError /> },
  {
    path: "/",
    element: <Protected />,
    errorElement: <AppError />,
    children: [
      {
        errorElement: <PageError />,
        children: [
          { index: true, element: <HomePage /> },
          { path: "accounts", element: <AccountsPage /> },
          { path: "accounts/:id", element: <AccountPage /> },
          { path: "briefs", element: <BriefsPage /> },
          { path: "briefs/:id", element: <BriefPage /> },
          { path: "drafts", element: <DraftsPage /> },
          { path: "drafts/:id", element: <DraftPage /> },
          { path: "tasks", element: <TasksPage /> },
          { path: "assistant", element: <AssistantRoute /> },
          { path: "analytics", element: <AnalyticsPage /> },
          { path: "settings", element: <SettingsPage /> },
          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);

export function App() {
  return (
    <SessionProvider>
      <RouterProvider router={router} />
    </SessionProvider>
  );
}
