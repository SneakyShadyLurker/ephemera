import { CONTENT_TAG_HEADER } from "@ephemera/server/content-tag";
import type { MouseEvent } from "react";
import { api, apiFetch } from "../api.ts";
import { isAppleTouch } from "../app/form-factor.ts";
import { SignedOut } from "./signin.ts";

/**
 * True only when Ephemera itself answered: a download link answered by the
 * sign-in redirect would take the whole tab to the portal (Chromium follows
 * it as a navigation), and the chat with it. The confirming request also
 * renews Authelia's inactivity window, so the download that follows at once
 * meets a live session.
 */
async function sessionAlive(): Promise<boolean> {
  try {
    return (await api.settings.$get()).ok;
  } catch {
    return false;
  }
}

const UNPREPARED = "Not exported: the file could not be prepared. Try again.";

/** The export route's own file; what kept it back is said inline, and an ended session by its own notice. */
async function exported(
  href: string,
  onError: ((message: string) => void) | undefined,
): Promise<Response | null> {
  try {
    const response = await apiFetch(href, { signal: AbortSignal.timeout(30_000) });
    if (response.ok) return response;
    await response.body?.cancel();
    onError?.(
      response.status === 413
        ? "Not exported: this saved item exceeds the file limits. Shorten its text, then try again."
        : UNPREPARED,
    );
  } catch (error) {
    if (!(error instanceof SignedOut)) onError?.(UNPREPARED);
  }
  return null;
}

/** How long a file whose share sheet was refused waits for a second tap. */
const WAITING_MS = 30_000;
/** That file, in this tab's memory alone, and the tag its route gave it. */
let waiting: { href: string; file: File; tag: string } | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;

function keepWaiting(next: typeof waiting): void {
  clearTimeout(expiry);
  waiting = next;
  if (next !== null) expiry = setTimeout(() => keepWaiting(null), WAITING_MS);
}

/**
 * Hands an export to the system's share sheet: Save Image, Save to Files or
 * another app. On an iPhone's Home Screen a download takes the whole window to
 * a page about the file with no way back, and the chat is gone with it.
 * Safari opens the sheet only close upon a tap; a file that took longer is
 * kept a moment, and the next tap only asks whether it is still the current
 * one: its tag comes ahead of the bytes.
 */
async function share(
  href: string,
  name: string,
  ready: () => Promise<boolean>,
  onError: ((message: string) => void) | undefined,
): Promise<void> {
  if (!(await ready())) return;
  const kept = waiting?.href === href ? waiting : null;
  keepWaiting(null);
  const response = await exported(href, onError);
  if (response === null) return;
  const tag = response.headers.get(CONTENT_TAG_HEADER);
  let file: File;
  if (kept !== null && kept.tag === tag) {
    void response.body?.cancel();
    // The same bytes, under the name the item has now.
    file = kept.file.name === name ? kept.file : new File([kept.file], name, kept.file);
  } else {
    try {
      const type = response.headers.get("Content-Type")?.split(";")[0] ?? "";
      file = new File([await response.blob()], name, { type });
    } catch {
      onError?.(UNPREPARED);
      return;
    }
  }
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    const reason = error instanceof DOMException ? error.name : "";
    if (reason === "NotAllowedError") {
      if (tag !== null) keepWaiting({ href, file, tag });
      onError?.("The file is ready. Tap again to save or share it.");
      // Dismissed, or a sheet from an earlier tap is still open.
    } else if (reason !== "AbortError" && reason !== "InvalidStateError") onError?.(UNPREPARED);
  }
}

/**
 * An export link's click: the file downloads once `ready` (pending edits
 * saved first) and the session is confirmed; signed out, the sign-in notice
 * shows and the tab stays. A modified or middle click keeps the browser's
 * own behavior (a new tab can take the redirect). The link it downloads
 * through is same-origin and short-lived. On an iPhone or iPad the file goes
 * to the share sheet instead (`share`).
 */
export function downloadWhenSignedIn(
  event: MouseEvent<HTMLAnchorElement>,
  ready: () => Promise<boolean> = async () => true,
  onError?: (message: string) => void,
): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
  if (event.shiftKey || event.altKey) return;
  event.preventDefault();
  const { href, download } = event.currentTarget;
  if (isAppleTouch()) {
    void share(href, download, ready, onError);
    return;
  }
  // Preflight the same native file so a refusal stays inline, without navigating.
  void (async () => {
    const response =
      (await ready()) && (await sessionAlive()) ? await exported(href, onError) : null;
    if (response === null) return;
    void response.body?.cancel();
    const link = document.createElement("a");
    link.href = href;
    link.download = download;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
  })();
}
