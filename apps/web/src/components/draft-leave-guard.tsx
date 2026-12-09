import { useBlocker } from "@tanstack/react-router";
import { useEffect } from "react";
import { AlertDialog, AlertDialogClose, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { identity } from "../signin/identity.ts";

/**
 * Shared route + `beforeunload` leave guard for transient in-memory draft
 * screens (Create with AI, Collection AI Rework). While `saving` is true, the
 * dialog shows the wait copy with only Stay; once `autoProceed` flips true the
 * held navigation continues automatically.
 */
export function DraftLeaveGuard({
  saving,
  unsettled,
  guarded,
  shouldBlock,
  shouldProceed,
  savingTitle,
  savingDescription,
  leaveTitle,
  leaveDescription,
}: {
  saving: boolean;
  /** Whether an unsaved draft or review is still open (re-evaluates `shouldProceed` on change). */
  unsettled: boolean;
  /** Live check for `beforeunload` (wrapped with `identity.guard`). */
  guarded: () => boolean;
  /** Route-navigation check when pathname changes. */
  shouldBlock: () => boolean;
  /** Called in an effect while blocked; returning true proceeds with the held navigation. */
  shouldProceed?: () => boolean;
  savingTitle: string;
  savingDescription: string;
  leaveTitle: string;
  leaveDescription: string;
}) {
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && shouldBlock(),
    enableBeforeUnload: identity.guard(guarded),
    withResolver: true,
  });
  const blocked = blocker.status === "blocked";
  const proceed = blocker.proceed;
  useEffect(() => {
    if (blocked && (shouldProceed ? shouldProceed() : !saving && !unsettled)) proceed?.();
  }, [blocked, saving, unsettled, shouldProceed, proceed]);
  return (
    <AlertDialog open={blocked} onOpenChange={(open) => !open && blocker.reset?.()}>
      <AlertDialogContent
        title={saving ? savingTitle : leaveTitle}
        description={saving ? savingDescription : leaveDescription}
      >
        <AlertDialogClose render={<Button variant="quiet" />} onClick={() => blocker.reset?.()}>
          Stay
        </AlertDialogClose>
        {!saving && (
          <AlertDialogClose
            render={<Button variant="dangerSolid" />}
            onClick={() => blocker.proceed?.()}
          >
            Leave
          </AlertDialogClose>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
