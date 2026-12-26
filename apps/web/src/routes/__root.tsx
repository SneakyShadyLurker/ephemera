import { CSPProvider } from "@base-ui/react/csp-provider";
import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet, useRouterState } from "@tanstack/react-router";
import { type ComponentType, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useFormFactor } from "@/app/form-factor.ts";
import { Destinations, Rail } from "@/app/Navigation.tsx";
import { getLoadedNavSheet, loadNavSheet } from "@/app/nav-sheet-loader.ts";
import { NotFoundScreen, SkipToContent } from "@/app/Screen.tsx";
import { ThemeSwitch } from "@/app/ThemeSwitch.tsx";
import { ThemeProvider } from "@/app/theme.tsx";
import { UpdateFloat } from "@/app/UpdateFloat.tsx";
import { setNavOpen, uiStore, useUi } from "@/app/ui.ts";
import { CloseIcon, MarkIcon, SettingsIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SettingsSaveFloat } from "../settings/SaveFloat.tsx";
import { settingsQuery } from "../settings/settings.ts";
import { WindowLink } from "../settings/window-link.tsx";
import { SignInFloat } from "../signin/SignInSlots.tsx";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  // The saved selection and theme are there before the first render; a server that
  // cannot answer leaves the tab on the fallback settings instead of an error screen.
  loader: ({ context }) =>
    context.queryClient.query({ ...settingsQuery, staleTime: "static" }).catch(() => undefined),
  component: AppShell,
  notFoundComponent: NotFoundScreen,
});

/**
 * Loads the swipeable phone navigation drawer on demand without risking the
 * shell or `<Outlet />`: if the lazy chunk fails to load, a native modal
 * `<dialog>` provides working fallback navigation (focus-trapped, scrim
 * backdrop, Escape/backdrop dismissal, Appearance shortcut) and stays usable
 * across subsequent opens while retrying the chunk load in the background.
 */
function PhoneNavHost() {
  const open = useUi((state) => state.navOpen);
  const [Sheet, setSheet] = useState<ComponentType | null>(() => getLoadedNavSheet());
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open || Sheet !== null) return;
    const ready = getLoadedNavSheet();
    if (ready !== null) {
      setSheet(() => ready);
      setFailed(false);
      return;
    }
    let active = true;
    void loadNavSheet().then(
      (component) => {
        if (active) {
          setSheet(() => component);
          setFailed(false);
        }
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [open, Sheet]);

  if (Sheet !== null) return <Sheet />;
  if (!open || !failed) return null;
  return <PhoneNavFallback />;
}

/** Native modal `<dialog>` fallback when the lazy drawer chunk is unavailable. */
function PhoneNavFallback() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal();
    return () => {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      // Restore focus to the trigger when closing (skip when upgrading live to the loaded Drawer).
      if (!uiStore.getState().navOpen && opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        setNavOpen(false);
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) setNavOpen(false);
      }}
      className="fixed inset-x-0 top-auto bottom-0 m-0 max-h-[85dvh] w-full max-w-none flex-col rounded-t-xl border-rush border-t bg-surface p-0 text-ink shadow-overlay backdrop:bg-scrim open:flex"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-rush border-b px-4 py-3">
          <h2 id={titleId} className="flex items-center gap-2 pl-2 font-normal">
            <MarkIcon size={20} />
            <span className="font-display text-wordmark tracking-[0.04em]">Ephemera</span>
          </h2>
          <Button size="icon" aria-label="Close navigation" onClick={() => setNavOpen(false)}>
            <CloseIcon size={20} />
          </Button>
        </div>
        <nav
          aria-label="Main"
          className="min-h-0 overflow-y-auto px-3 pt-3 pb-[calc(1rem+var(--safe-bottom))]"
        >
          <Destinations layout="sheet" onNavigate={() => setNavOpen(false)} />
          <div className="mt-3 grid gap-2 border-rush border-t px-4 pt-3">
            <ThemeSwitch labelled />
            <WindowLink
              model={null}
              section="appearance"
              onClick={() => setNavOpen(false)}
              className="row flex min-h-11 items-center gap-3 rounded-md px-3 text-ink text-ui"
            >
              <SettingsIcon size={20} />
              Appearance
            </WindowLink>
          </div>
        </nav>
      </div>
    </dialog>
  );
}

function AppShell() {
  const formFactor = useFormFactor();
  return (
    // Base UI renders no style elements, so the CSP needs no inline-style allowance.
    <CSPProvider disableStyleElements>
      <ThemeProvider>
        <TooltipProvider>
          <div className="flex h-dvh overflow-clip pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
            <SkipToContent />
            <div aria-hidden="true" className="status-edge" />
            {formFactor === "phone" ? <PhoneNavHost /> : <Rail compact={formFactor === "tablet"} />}
            <div className="relative flex min-w-0 flex-1">
              <Outlet />
              <NavigationPending />
              {/* Over the top of the content column: a settings save that is taking a while. */}
              <div className="pointer-events-none absolute inset-x-0 top-0 z-(--z-float) flex flex-col items-center gap-2 px-5 pt-[calc(0.75rem+env(safe-area-inset-top))] tablet:px-6 tablet:pt-6">
                <SettingsSaveFloat />
              </div>
              {/* Over the bottom, clear of the headings: the update, then sign-in. The chat docks both above its composer. */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-(--z-float) flex flex-col items-center gap-2 px-5 pb-[calc(0.75rem+var(--safe-bottom))] tablet:px-6 tablet:pb-6">
                <UpdateFloat />
                <SignInFloat />
              </div>
            </div>
          </div>
        </TooltipProvider>
      </ThemeProvider>
    </CSPProvider>
  );
}

/** Keep the current screen while a destination loads; a lasting wait lights its top edge. */
function NavigationPending() {
  const loading = useRouterState({ select: (state) => state.isLoading });
  return loading ? (
    <div
      role="status"
      className="lamplight-late pointer-events-none absolute inset-x-0 top-0 z-(--z-float) h-px bg-rush"
    >
      <span className="sr-only">Loading page…</span>
      <span aria-hidden="true" className="lamplight-edge" />
    </div>
  ) : null;
}
