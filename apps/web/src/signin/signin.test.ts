import { afterEach, describe, expect, it, vi } from "vitest";
import { createIdentity, IdentityChanged } from "./identity.ts";
import { createSignIn, RENEWAL_PASS_MS, retryable, SignedOut } from "./signin.ts";

afterEach(() => void vi.useRealTimers());

/** A signed-out tab of alice's, and the renewal page's channel to it. */
function signedOut() {
  let heard: ((data: unknown) => void) | undefined;
  const leave = vi.fn();
  const signIn = createSignIn({
    open: () => {},
    channel: () => ({
      listen: (handler) => {
        heard = handler;
      },
      close: () => {
        heard = undefined;
      },
    }),
    identity: createIdentity(() => "alice", leave),
  });
  expect(heard).toBeUndefined();
  signIn.signedOut();
  const state = () => signIn.store.getState();
  expect(state().phase).toBe("expired");
  return { signIn, state, leave, announce: (user: string) => heard?.({ type: "renewed", user }) };
}

describe("a renewal", () => {
  it("resumes the saves, then the waiting message, once", async () => {
    const { signIn, state, announce } = signedOut();
    const order: string[] = [];
    signIn.onRenewed(() => {
      order.push("message");
      return "send";
    }, "resume");
    signIn.onRenewed(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("save");
      return "edits";
    });
    // One owner's failure is not another's.
    signIn.onRenewed(() => Promise.reject(new Error("boom")));
    announce("alice");
    await vi.waitFor(() => expect(state()).toMatchObject({ phase: "renewed", resumed: "send" }));
    await signIn.renewed();
    expect(order).toEqual(["save", "message"]);
  });

  it("as another user resumes nothing and leaves the tab", async () => {
    const { signIn, state, announce, leave } = signedOut();
    const resume = vi.fn();
    signIn.onRenewed(resume);
    announce("bob");
    await Promise.resolve();
    expect(leave).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
    expect(state().phase).toBe("expired");
  });

  it("that is refused again says so and listens again", async () => {
    const { signIn, state, announce } = signedOut();
    const stop = signIn.onRenewed(() => void signIn.signedOut());
    await signIn.renewed();
    expect(state().phase).toBe("still-expired");
    stop();
    announce("alice");
    await vi.waitFor(() => expect(state().phase).toBe("renewed"));
  });

  it("is not undone by the late refusal of a request sent before it", async () => {
    const { signIn, state } = signedOut();
    const before = signIn.pass();
    signIn.onRenewed(() => void signIn.signedOut(before));
    await signIn.renewed();
    expect(signIn.signedOut(before)).toBe(false);
    expect(state().phase).toBe("renewed");
    signIn.signedOut(signIn.pass());
    expect(state().phase).toBe("expired");
  });

  it("ends after its bound, and sends no message past an unfinished save into a new expiry", async () => {
    vi.useFakeTimers();
    const { signIn, state } = signedOut();
    const save = Promise.withResolvers<void>();
    const message = vi.fn();
    signIn.onRenewed(() => save.promise);
    signIn.onRenewed(message, "resume");
    const renewing = signIn.renewed();
    await vi.advanceTimersByTimeAsync(RENEWAL_PASS_MS);
    await renewing;
    expect(state().phase).toBe("renewed");
    expect(signIn.savesSettled()).toBe(false);
    signIn.signedOut(signIn.pass());
    save.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(message).not.toHaveBeenCalled();
  });
});

it("counts a request answered since the tab signed out as a renewal, never an older one", async () => {
  const { signIn, state } = signedOut();
  signIn.confirmed(null);
  expect(state().phase).toBe("expired");
  signIn.confirmed(signIn.outage());
  await vi.waitFor(() => expect(state().phase).toBe("renewed"));
});

it("retries what a sign-in or another user would not refuse again", () => {
  expect(retryable(new Error("unreachable"))).toBe(true);
  expect(retryable(new SignedOut(true))).toBe(true);
  expect(retryable(new SignedOut())).toBe(false);
  expect(retryable(new IdentityChanged())).toBe(false);
});
