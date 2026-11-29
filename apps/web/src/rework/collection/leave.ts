/** What held a navigation away from the screen: a write pass, or a run or review to drop. */
export type LeaveBlock = "write" | "run";

/**
 * Whether a held navigation goes on without the owner's answer: only one a
 * write pass held, once the pass has ended. A discard confirmation stays
 * until the owner answers it.
 */
export const leavesOnItsOwn = ({
  blocked,
  by,
  saving,
  open,
}: {
  blocked: boolean;
  by: LeaveBlock | null;
  saving: boolean;
  open: boolean;
}): boolean => blocked && by === "write" && !saving && !open;
