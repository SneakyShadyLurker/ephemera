import {
  artLayout,
  PERSON_METAPROMPTS,
  type PictureSubject,
  savedCardKind,
  sceneMetaprompt,
  scenePrompt,
  sceneRequestSchema,
  sceneWorkflowQuerySchema,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { pictureDue } from "./album.ts";
import {
  ART_TIMEOUT_MS,
  admittedWorkflow,
  artEventStream,
  MAX_CREATOR_BODY_BYTES,
  paint,
} from "./art.ts";
import { workflowLike } from "./comfyui/origin.ts";
import type { CreatorDeps } from "./creator.ts";
import { boundedBody, requestLifetime } from "./lifetime.ts";
import { characterParam, invalid, invalidRequest } from "./routes.ts";
import type { UserEnv } from "./user.ts";

/*
 * Picture this scene (PRINCIPLES.md 1): the scene source the tab built from
 * the card and the chat's latest turns and the image prompt written from it
 * are chat content. They live in this request's memory only and are never
 * written, cached or logged. The one picture painted streams to the browser
 * in the framed art stream and, while the character's album is on, is kept
 * there (album.ts): its pixels, what it is of and nothing it was made from. A Subject or Group card's stored portrait
 * goes to a model that reads images. Only the private worker can receive a
 * reference crop or, with SAM3 enabled, a Subject portrait for detection.
 * A Scenario card sends no portrait anywhere, and neither does a picture of
 * someone else of the cast.
 */

const SCENE_ERROR = "scene.error";

export function createSceneApi(deps: CreatorDeps) {
  const { log } = deps;
  return new Hono<UserEnv>()
    .get(
      "/workflow/:characterId",
      characterParam,
      zValidator("query", sceneWorkflowQuerySchema, invalid),
      async (c) => {
        const { stores } = c.var.user;
        const { characterId } = c.req.valid("param");
        const { chosen, portrait, fallback } = c.req.valid("query");
        const answer = await workflowLike(deps.comfyui, {
          // An unknown character has no record either; the picture's own request says it is gone.
          current: () => {
            const catalog = deps.catalogFor(c);
            const saved = stores.settings.get().comfyuiWorkflow;
            const { characters } = stores;
            const origin = characters.portraitOrigin(characterId);
            const same =
              origin !== undefined && characters.portraitVersion(characterId) === portrait;
            return {
              chosen: same ? chosen : undefined,
              origin,
              catalog,
              // The tab's default may be deleted since: the saved one then follows.
              fallback: catalog.requested(fallback, saved) ?? catalog.known(saved),
            };
          },
          baseUrl: stores.settings.get().comfyuiBaseUrl,
          signal: c.req.raw.signal,
        });
        if (answer.status.state === "unavailable")
          log.warn({ event: "scene.workflow", errorClass: answer.status.reason });
        return c.json(answer, 200);
      },
    )
    .post(
      "/",
      requestLifetime(ART_TIMEOUT_MS, deps.onStreamingRequest),
      boundedBody(MAX_CREATOR_BODY_BYTES),
      zValidator("json", sceneRequestSchema, invalid),
      (c) => {
        const {
          model,
          reasoning,
          source,
          characterId,
          photo,
          focus,
          person,
          picture,
          memoryId,
          ...body
        } = c.req.valid("json");
        // The run reads the requester's own stores after the handler returned.
        const { user } = c.var;
        const { characters } = user.stores;
        const saved = user.stores.settings.get();
        let subject: PictureSubject =
          person === undefined
            ? { kind: photo ?? "scene", person: null }
            : { kind: "portrait", person };
        const workflow = admittedWorkflow(deps.catalogFor(c), body.workflow, saved.comfyuiWorkflow);
        if (workflow === undefined) return invalidRequest(c);
        return artEventStream(c, deps.stopping, { log, event: SCENE_ERROR }, (send, signal) => {
          const due = pictureDue(user, log, { id: picture, characterId, memoryId });
          return paint(deps, {
            event: "scene",
            model,
            reasoning,
            settings: saved,
            workflow,
            count: 1,
            /*
             * The character comes from the requester's own instance, so another
             * user's id finds nothing. Its kind is the stored card's, whatever
             * the tab sent.
             */
            source: () => {
              const character = characters.get(characterId);
              if (character === undefined) return "not_found";
              // Someone of the cast, from their own notes alone: never with the card's portrait.
              if (focus === "person") {
                return {
                  kind: "subject",
                  instructions: PERSON_METAPROMPTS[workflow.family],
                  requirements: { people: 1 },
                  text: () => source,
                };
              }
              const kind = savedCardKind(character.card.tags);
              // The moment is seen through the owner's eyes; a photo keeps its own capture.
              const writing = (capture?: typeof photo) => {
                const pov = capture === undefined;
                const layout = artLayout(workflow, kind, "scene", { pov }) !== null;
                const instructions = (compact = false) =>
                  sceneMetaprompt(workflow.family, kind, {
                    layout,
                    photo: capture,
                    compact,
                    fallback: pov && photo !== undefined,
                    passage: focus === "passage",
                  });
                return {
                  instructions: instructions(),
                  ...(pov ? { compactInstructions: () => instructions(true) } : {}),
                  requirements: { pov, ...(pov ? {} : { photo: true }) },
                  text: (portrait: boolean) =>
                    scenePrompt(source, portrait, workflow.family, layout),
                };
              };
              return {
                kind,
                ...(kind === "scenario"
                  ? {}
                  : {
                      portrait: async () => (await characters.portrait(characterId, "full"))?.bytes,
                    }),
                ...writing(photo),
                ...(photo === undefined
                  ? {}
                  : {
                      // The chat held no such photo after all: the album says what was painted.
                      moment: () => {
                        subject = { kind: "scene", person: null };
                        return writing();
                      },
                    }),
              };
            },
            cacheKey: body.cacheKey,
            ratio: user.calibration.get(model) ?? 1,
            keep: (png) => due.keep(subject, png),
            send,
            signal,
          }).finally(due.release);
        });
      },
    );
}
