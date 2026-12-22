import type { CreatorErrorCode } from "@ephemera/core";

/** Why a ComfyUI request or run failed; a reason, never ComfyUI's text. */
export type ComfyuiFailure =
  /** The address's origin is not in COMFYUI_ALLOWED_ORIGINS: nothing is sent. */
  | "not_allowed"
  /** No answer, a refused redirect, or an error status. */
  | "unreachable"
  /** The bearer token is missing or wrong. */
  | "unauthorized"
  /** A token is configured and the address is plain http: nothing is sent. */
  | "insecure"
  /** Atelier's private worker answered but is not ready, or refused the lease. */
  | "not_ready"
  /** ComfyUI refused the graph (validation or node errors). */
  | "rejected"
  /** The private worker did not take the reference image as a job input. */
  | "upload"
  /** The run failed or was interrupted inside ComfyUI. */
  | "execution"
  /** The WebSocket failed or closed before the run finished. */
  | "socket"
  /** A response, frame or image was larger than its cap. */
  | "oversized"
  /** An answer ComfyUI should not give, such as another prompt id. */
  | "invalid_response"
  /** Not exactly the run's count of PNGs of 1024 x 1536 in the layout the browser decodes. */
  | "invalid_output"
  /** The caller's signal ended the run. */
  | "aborted"
  /** The workflow has classes the allowlist no longer admits: nothing is sent. */
  | "blocked";

/** A content-free failure: its message and fields name the reason only. */
export class ComfyuiError extends Error {
  override name = "ComfyuiError";
  readonly reason: ComfyuiFailure;
  /** What the art stream reports (packages/core creator schema). */
  readonly code: CreatorErrorCode;
  /** An error status that says nothing about the request itself, so it may be tried again. */
  readonly transient: boolean;
  constructor(reason: ComfyuiFailure, code: CreatorErrorCode = "comfyui", transient = false) {
    super(`ComfyUI failed: ${reason}`);
    this.reason = reason;
    this.code = code;
    this.transient = transient;
  }
}
