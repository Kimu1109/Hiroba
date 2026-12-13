import { useEffect } from "react";
import { AuthProvider, useAuth } from "./auth.tsx";
import { match, navigate, usePath } from "./router.ts";
import { LoginPage } from "./pages/Login.tsx";
import { BoardsPage } from "./pages/Boards.tsx";
import { InvitePage } from "./pages/Invite.tsx";
import { BenchPage, BoardPage } from "./pages/Board.tsx";
import { PublicPage } from "./pages/Public.tsx";
import { PresenterPage } from "./pages/Presenter.tsx";
import { AdminPage } from "./pages/Admin.tsx";
import { ResetPage } from "./pages/Reset.tsx";
import { Brand, BrandingEffects } from "./components/Brand.tsx";
import { ForgotPage, SettingsPage, UnsubscribePage, VerifyEmailPage } from "./pages/Settings.tsx";
import { useAccountTheme } from "./theme.ts";

export function App() {
  return (
    <AuthProvider>
      <BrandingEffects />
      <Routes />
    </AuthProvider>
  );
}

function Routes() {
  const path = usePath();
  const { user, loading, config } = useAuth();
  // the screen's colours follow the account once logged in (D72)
  useAccountTheme(user?.theme);
  let m: Record<string, string> | null;

  // "/" is the admin's public top board when one is set (D13); otherwise it leads into the app
  const top = config?.topBoardSlug ?? null;
  // pages that need a login send you there and back
  const needsLogin = (path === "/" && !top) || path === "/boards" || path === "/admin" || path === "/settings";
  useEffect(() => {
    if (loading) return;
    // a fresh install sends the entry pages to "create the admin account" (not /bench, /b/..., /invite/...)
    if (config?.needsSetup && (needsLogin || path === "/login")) navigate("/signup", { replace: true });
    else if (needsLogin && !user) navigate(`/login${path === "/" ? "" : `?next=${encodeURIComponent(path)}`}`, { replace: true });
    else if (path === "/" && user && !top) navigate("/boards", { replace: true });
    else if ((path === "/login" || path === "/signup") && user) navigate("/boards", { replace: true });
  }, [loading, user, path, needsLogin, config?.needsSetup, top]);

  if (loading) return null;
  if (path === "/login") return <LoginPage mode="login" />;
  if (path === "/signup") return <LoginPage mode="signup" />;
  if (path === "/bench") return <BenchPage />;
  if (path === "/boards") return user ? <BoardsPage /> : null;
  if ((m = match("/b/:id/presenter", path))) return user ? <PresenterPage boardId={m.id!} /> : null;
  if ((m = match("/b/:id", path))) return <BoardPage key={m.id} id={m.id!} />;
  if ((m = match("/invite/:token", path))) return <InvitePage token={m.token!} />;
  if ((m = match("/s/:slug", path))) return <PublicPage key={m.slug} slug={m.slug!} />;
  if ((m = match("/reset/:token", path))) return <ResetPage token={m.token!} />;
  if (path === "/admin") return user ? <AdminPage /> : null;
  if (path === "/settings") return user ? <SettingsPage /> : null;
  if (path === "/forgot") return <ForgotPage />;
  if ((m = match("/verify-email/:token", path))) return <VerifyEmailPage token={m.token!} />;
  if ((m = match("/unsubscribe/:token", path))) return <UnsubscribePage token={m.token!} />;
  if (path === "/") return top ? <PublicPage slug={top} /> : null;
  return (
    <main className="auth-page">
      <div className="card auth-card">
        <h1 className="brand-lg"><Brand large /></h1>
        <p>ページが見つかりません。</p>
      </div>
    </main>
  );
}
