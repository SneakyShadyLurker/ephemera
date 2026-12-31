/** Stand-ins for `vi.mock` in tests that render the chat to static markup. */
import { createChatStore } from "./store.ts";

/** `session.ts` with a bare chat store the test fills, read as it is now and not as it began. */
export function bareSession() {
  const chatStore = createChatStore(
    async function* () {},
    () => ({
      model: "model-a",
      samplerPresetId: null,
      promptPresetId: null,
      characterId: "ava",
      personaId: null,
      reasoning: null,
      reasoningEffort: null,
    }),
    { clock: () => ({ now: 0, timeZone: "UTC" }), fetchPreview: () => new Promise(() => {}) },
  );
  type State = ReturnType<typeof chatStore.getState>;
  return {
    chatStore,
    useChat: <T>(selector: (state: State) => T) => selector(chatStore.getState()),
  };
}

/** `form-factor.ts` on a desktop. */
export const DESKTOP = {
  useFormFactor: () => "desktop",
  useSlimPhone: () => false,
  useCoarsePointer: () => false,
};

/** `reduced-motion.ts` with motion on. */
export const MOVING = { useReducedMotion: () => false, scrollBehavior: () => "instant" };
