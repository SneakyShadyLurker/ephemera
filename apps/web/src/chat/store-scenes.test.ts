import {
  type ArtStreamEvent,
  blankCard,
  type CreatorArtStatus,
  type SceneRequest,
} from "@ephemera/core";
import { describe, expect, it } from "vitest";
import { SignedOut } from "../signin/signin.ts";
import { tick } from "../testing.ts";
import { photoOffer } from "./photo-offer.ts";
import { hasChatContent, rememberableTurns } from "./store.ts";
import { assistant, handStream, messageId, testChat } from "./store-testing.ts";

const CHARACTER = "6f0c1b8e-2d4f-4c1a-9b3e-5a7d8c9e0f12";
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const IMAGE: ArtStreamEvent = { type: "image", index: 0, png: PNG };
const FAILED: ArtStreamEvent = { type: "error", code: "comfyui" };
const NELL = {
  entryId: "11111111-1111-4111-8111-111111111111",
  name: "Nell",
  notes: "hair: copper",
};

/** A chat whose pictures the test paints by hand; `server` changes in place. */
function sceneChat() {
  const server: { status: () => Promise<CreatorArtStatus>; readable: boolean } = {
    status: async () => ({ state: "ready" }),
    readable: true,
  };
  const calls: {
    request: SceneRequest;
    signal: AbortSignal;
    push: (event: ArtStreamEvent) => void;
    finish: () => void;
  }[] = [];
  const chat = testChat(
    { characterId: CHARACTER, personaId: "ash" },
    {
      scene: {
        streamScene: async (request, signal) => {
          const { stream, push, finish } = handStream<ArtStreamEvent>();
          calls.push({ request, signal, push, finish: () => finish() });
          return stream;
        },
        prepare: async () => ({ workflow: "moss-second", status: await server.status() }),
        readable: async () => server.readable,
        workflow: () => ({ fallback: "settings-choice" }),
        imagePromptModel: () => null,
        subject: async () => ({
          card: { ...blankCard("Ava"), description: "Tall, with copper hair." },
          persona: "Ash",
        }),
        painted: () => {},
        file: async () => true,
      },
    },
  );
  const { state } = chat;
  /** The picture asked for last arrives with `events`, then its run ends. */
  const arrive = async (...events: ArtStreamEvent[]) => {
    for (const event of events) calls.at(-1)?.push(event);
    calls.at(-1)?.finish();
    await tick();
  };
  const press = async () => {
    state().pictureScene();
    await tick();
  };
  const portray = async (person = NELL) => {
    state().picturePerson(person);
    await tick();
  };
  return {
    ...chat,
    server,
    calls,
    arrive,
    press,
    portray,
    paint: async () => {
      await press();
      await arrive(IMAGE, { type: "done" });
    },
    item: () => state().scenes.at(-1),
    runs: () => state().scenes.map((item) => item.run.status),
  };
}

async function lakeChat() {
  const chat = sceneChat();
  await chat.say("We walk to the lake.", "Ava kneels by the water.");
  return chat;
}

describe("a picture of the scene", () => {
  it("is asked for from the card and the story, stands with its reply and never reaches a prompt", async () => {
    const chat = await lakeChat();
    const before = (await chat.preview()).request;
    const remembered = rememberableTurns(chat.state(), 0);
    await chat.paint();
    expect(chat.calls[0]?.request).toMatchObject({
      model: "model-a",
      workflow: "moss-second",
      characterId: CHARACTER,
      kind: "subject",
    });
    const { source = "" } = chat.calls[0]?.request ?? {};
    for (const part of ["Tall, with copper hair.", "Ash: We walk", "Ava: Ava kneels"])
      expect(source).toContain(part);
    expect(chat.item()).toMatchObject({
      anchorId: messageId(chat.state(), 1),
      run: { status: "complete" },
      png: PNG,
    });
    expect((await chat.preview()).request).toEqual(before);
    expect(rememberableTurns(chat.state(), 0)).toEqual(remembered);
  });

  it("of a passage tells the story up to its reply, not a failed one's", async () => {
    const chat = await lakeChat();
    await chat.say("And then?", "She runs back.");
    const [, reply] = chat.state().messages;
    const replyId = reply?.role === "assistant" ? (reply.replies[0]?.id ?? "") : "";
    const text = " Ava kneels by the water. ";
    chat.state().picturePassage({ messageId: reply?.id ?? "", replyId, text });
    await tick();
    const { source = "", focus } = chat.calls[0]?.request ?? {};
    expect(focus).toBe("passage");
    expect(source).toContain("We walk to the lake.");
    expect(source).not.toContain("She runs back.");
    expect(source.endsWith("<passage>\nAva kneels by the water.\n</passage>")).toBe(true);
    expect(chat.item()).toMatchObject({ anchorId: reply?.id, replyId });
    await chat.arrive(IMAGE);

    await chat.say("More", "She stands and", new Error("lost"));
    const cut = assistant(chat.state());
    chat.state().picturePassage({
      messageId: cut.id,
      replyId: cut.replies[0]?.id ?? "",
      text: "She stands and",
    });
    await tick();
    expect(chat.calls).toHaveLength(1);
  });

  it("is refused without a character or a turn, and while a reply or another is on its way", async () => {
    const chat = sceneChat();
    await chat.press();
    chat.state().setDraft("Hi");
    const sending = chat.state().send();
    await chat.press();
    await chat.answer(sending, "Hello");
    chat.selection.characterId = null;
    await chat.press();
    expect(chat.calls).toHaveLength(0);
    chat.selection.characterId = CHARACTER;
    await chat.press();
    await chat.press();
    expect(chat.calls).toHaveLength(1);
  });

  it("is complete once it is whole, whatever follows it; without one it failed", async () => {
    const chat = await lakeChat();
    await chat.press();
    await chat.arrive(IMAGE, FAILED);
    expect(chat.item()).toMatchObject({ run: { status: "complete" }, png: PNG });
    await chat.press();
    await chat.arrive();
    await chat.press();
    await chat.arrive(FAILED, IMAGE);
    expect(chat.runs()).toEqual(["complete", "failed"]);
    expect(chat.item()?.png).toBeUndefined();
  });

  it("is ended by Stop and by Clear, and a late one lands nowhere", async () => {
    const chat = await lakeChat();
    for (const stop of [chat.state().stopScene, chat.state().stop, chat.state().clear]) {
      await chat.press();
      const { signal } = chat.calls.at(-1) ?? {};
      stop();
      expect(signal?.aborted).toBe(true);
      await chat.arrive(IMAGE);
      expect(chat.item()?.png).toBeUndefined();
    }
    expect(chat.state().scenes).toEqual([]);
  });

  it("goes again in place, from the moment it was asked for, once the painter is ready", async () => {
    const chat = await lakeChat();
    chat.server.status = async () => ({ state: "unavailable", reason: "unreachable" });
    await chat.press();
    expect(chat.item()?.run).toEqual({ status: "skipped", reason: "unavailable" });
    const id = chat.item()?.id ?? "";
    await chat.say("Later", "Much later");
    chat.server.status = async () => ({ state: "ready" });
    chat.state().retryScene(id);
    await tick();
    await chat.arrive(IMAGE);
    expect(chat.calls[0]?.request.source).not.toContain("Much later");
    expect(chat.state().scenes).toMatchObject([{ id, run: { status: "complete" } }]);
  });

  it("waits for a sign-in and goes once", async () => {
    const chat = await lakeChat();
    chat.server.status = () => Promise.reject(new SignedOut());
    await chat.press();
    expect(chat.runs()).toEqual(["waiting"]);
    chat.server.status = async () => ({ state: "ready" });
    chat.state().resumeScene();
    chat.state().resumeScene();
    await tick();
    expect(chat.calls).toHaveLength(1);
  });
});

describe("pictures and the chat they are in", () => {
  it("go with their alternate and come back with it, and with a Replace that stands", async () => {
    const chat = await lakeChat();
    await chat.paint();
    const first = chat.item();
    await chat.answer(chat.state().appendAlternate(), "Ava swims.");
    await chat.paint();
    await chat.press();
    chat.state().removeAlternate();
    expect(chat.calls.at(-1)?.signal.aborted).toBe(true);
    expect(chat.state().scenes).toEqual([first]);
    chat.state().undoDelete();
    expect(chat.runs()).toEqual(["complete", "complete"]);

    await chat.answer(chat.state().regenerate(), "", new Error("lost"));
    expect(chat.state().scenes).toHaveLength(2);
    await chat.answer(chat.state().regenerate(), "Ava dives.");
    expect(chat.state().scenes).toEqual([first]);
  });

  it("go for good with their message", async () => {
    const chat = await lakeChat();
    await chat.paint();
    chat.state().remove(messageId(chat.state(), 1));
    chat.state().undoDelete();
    expect(chat.state().messages).toHaveLength(2);
    expect(chat.state().scenes).toEqual([]);
  });

  it("are the user's content even beside an untouched greeting, and go with it", async () => {
    const chat = sceneChat();
    chat.state().setGreetings(["The pier, at dusk."]);
    expect(hasChatContent(chat.state())).toBe(false);
    await chat.paint();
    expect(hasChatContent(chat.state())).toBe(true);
    chat.state().setGreetings([]);
    expect(chat.state().scenes).toEqual([]);
  });
});

describe("a portrait of someone of the cast", () => {
  it("is asked for from their notes alone, and a new one takes the old one's place once it is there", async () => {
    const chat = await lakeChat();
    await chat.portray({ ...NELL, notes: "" });
    expect(chat.calls).toHaveLength(0);
    await chat.portray();
    expect(chat.calls[0]?.request).toMatchObject({ person: "Nell", source: "hair: copper" });
    expect(JSON.stringify(chat.calls[0]?.request)).not.toMatch(/lake|water|Tall/);
    await chat.arrive(IMAGE);
    const first = chat.item()?.id;
    await chat.portray();
    expect(chat.state().scenes[0]?.id).toBe(first);
    await chat.arrive(IMAGE);
    expect(chat.runs()).toEqual(["complete"]);
    expect(chat.item()?.id).not.toBe(first);
    // One the browser cannot draw takes no place.
    chat.server.readable = false;
    await chat.portray();
    await chat.arrive(IMAGE);
    expect(chat.runs()).toEqual(["complete", "failed"]);
  });

  it("sends nothing once the cast is off, though it was asked for before", async () => {
    const chat = await lakeChat();
    const ready = Promise.withResolvers<CreatorArtStatus>();
    chat.server.status = () => ready.promise;
    await chat.portray();
    chat.store.setState((state) => ({ cast: { ...state.cast, frequency: "off" } }));
    ready.resolve({ state: "ready" });
    await tick();
    expect(chat.calls).toEqual([]);
    expect(chat.runs()).toEqual(["stopped"]);
  });
});

it("a photo the newest exchange tells of is offered until it is asked for", async () => {
  const chat = sceneChat();
  const offer = () => photoOffer(chat.state());
  await chat.say("Send me a selfie?", "*She lifts her phone.* There.");
  const photo = offer();
  expect(photo).toMatchObject({ kind: "selfie" });
  await chat.paint();
  expect(chat.calls[0]?.request.photo).toBeUndefined();
  expect(offer()).toEqual(photo);
  chat.state().pictureScene(photo ?? undefined);
  await tick();
  expect(chat.calls[1]?.request.photo).toBe("selfie");
  expect(offer()).toBeNull();
  chat.state().stopScene();
  chat.state().hideScene(chat.item()?.id ?? "");
  expect(offer()).toEqual(photo);
  await chat.say("Lovely.", "Thank you.");
  expect(offer()).toBeNull();
});
