import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { z } from "zod";
import { useAuth } from "@/lib/auth";
import { launchTarget } from "@/lib/launch-home";
import { FullPageLoader } from "@/components/full-page-loader";
import { AuthShell, AuthLogo } from "@/components/auth/auth-shell";
import { SignInForm } from "@/components/auth/sign-in-form";
import { publicPageHead } from "@/lib/share-meta";
import { ChevronRight } from "lucide-react";

export const Route = createFileRoute("/auth")({
  head: () => publicPageHead({
    path: "/auth",
    label: "Sign In",
    shareTitle: "Sign in to JF Effect",
    description: "Open your JF Effect account with your email and password.",
  }),
  validateSearch: z.object({ next: z.string().optional() }),
  pendingComponent: () => <FullPageLoader />,
  component: AuthPage,
});

function AuthPage() {
  const { user, role, viewOnly, loading, signOut } = useAuth();
  const navigate = useNavigate();
  const { next } = Route.useSearch();

  useEffect(() => {
    if (!loading && user && role) {
      // Signed in: where every launch goes (Crew, or the workout they were in
      // the middle of); the finance login starts at its desk. A link they
      // were following (next) wins.
      const fallback = viewOnly ? "/finance" : launchTarget(user.id, role);
      // Only honor in-app relative paths to prevent open-redirect.
      const safeNext =
        next && next.startsWith("/") && !next.startsWith("//") ? next : null;
      if (safeNext) {
        navigate({ to: safeNext, replace: true });
      } else {
        navigate({ href: fallback, replace: true });
      }
    }
  }, [user, role, viewOnly, loading, navigate, next]);

  // Avoid flashing the login form while the session is still restoring,
  // or while an authenticated user with a resolved role is being routed.
  if (loading || (user && role)) {
    return <FullPageLoader label="Opening your account" />;
  }

  // A successful password login can establish the Supabase session before a
  // role lookup finishes. If role resolution ultimately fails, never strand
  // the user on an endless splash — give them a clear retry path while
  // preserving the authenticated session.
  if (user && !role) {
    return (
      <AuthShell>
        <div className="text-center">
          <AuthLogo size={64} />
          <h1 className="mt-6 text-[24px] font-semibold tracking-tight">Finishing your sign-in</h1>
          <p className="mx-auto mt-2 max-w-[300px] text-[15px] leading-relaxed text-muted-foreground">
            Your password was accepted, but your account access didn't finish loading.
          </p>
          <div className="mt-7 space-y-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex h-[54px] w-full items-center justify-center rounded-2xl bg-primary text-[17px] font-semibold text-primary-foreground transition active:scale-[0.985]"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              className="h-12 w-full rounded-2xl text-[15px] font-medium text-muted-foreground transition active:opacity-60"
            >
              Sign out
            </button>
          </div>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      footer={<NewHereFooter />}
    >
      <div className="text-center">
        <AuthLogo />
        <h1 className="mt-6 text-[30px] font-semibold leading-tight tracking-[-0.02em]">Welcome back</h1>
        <p className="mt-1.5 text-[16px] text-muted-foreground">Sign in to JF Effect</p>
      </div>
      <div className="mt-8">
        <SignInForm />
      </div>
    </AuthShell>
  );
}

/**
 * The way in for someone without an account: the training app is free (apply
 * at /join, no card). Coaching is never offered here: the iOS and Android apps
 * open on this page and sell nothing (native-purchases.ts); the web landing
 * page sells it.
 */
function NewHereFooter() {
  return (
    <div className="mx-auto w-full max-w-[380px]" data-new-here>
      <Link
        to="/join"
        className="flex min-h-[56px] items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 text-left transition active:scale-[0.985]"
      >
        <span className="min-w-0">
          <span className="block text-[13px] text-muted-foreground">New to JF Effect?</span>
          <span className="block text-[15px] font-semibold leading-tight">
            Join free <span className="font-normal text-muted-foreground">· no card needed</span>
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    </div>
  );
}
