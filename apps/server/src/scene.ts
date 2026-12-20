import {
  artLayout,
  MOSS_GROUP_SCENE,
  SCENE_METAPROMPTS,
  savedCardKind,
  scenePrompt,
  sceneRequestSchema,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import {
  ART_TIMEOUT_MS,
  admittedWorkflow,
  artEventStream,
  MAX_CREATOR_BODY_BYTES,
  paint,
} from "./art.ts";
import type { CreatorDeps } from "./creator.ts";
import { boundedBody, requestLifetime } from "./lifetime.ts";
import { invalid, invalidRequest } from "./routes.ts";
import type { UserEnv } from "./user.ts";

/*
 * Picture this scene (PRINCIPLES.md 1): the scene source the tab built from
 * the card and the chat's latest turns, the image prompt written from it and
 * the one picture painted are chat content. They live in this request's
 * memory only, stream to the browser in the framed art stream and are
 * never written, cached or logged. A Subject or Group card's stored portrait
 * goes to a model that reads images. Only the private worker can receive a
 * reference crop or, with SAM3 enabled, a Subject portrait for detection.
 * A Scenario card sends no portrait anywhere.
 */

const SCENE_ERROR = "scene.error";

export type SceneDeps = Pick<
  CreatorDeps,
  "log" | "catalog" | "upstream" | "comfyui" | "catalogFor" | "onStreamingRequest" | "stopping"
>;

export function createSceneApi(deps: SceneDeps) {
  const { log } = deps;
  return new Hono<UserEnv>().post(
    "/",
    requestLifetime(ART_TIMEOUT_MS, deps.onStreamingRequest),
    boundedBody(MAX_CREATOR_BODY_BYTES),
    zValidator("json", sceneRequestSchema, invalid),
    (c) => {
      const { model, reasoning, source, characterId, ...body } = c.req.valid("json");
      // The run reads the requester's own stores after the handler returned.
      const { characters } = c.var.user.stores;
      const saved = c.var.user.stores.settings.get();
      const workflow = admittedWorkflow(deps.catalogFor(c), body.workflow, saved.comfyuiWorkflow);
      if (workflow === undefined) return invalidRequest(c);
      return artEventStream(c, deps.stopping, { log, event: SCENE_ERROR }, (send, signal) => {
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
            const kind = savedCardKind(character.card.tags);
            const layoutScene = artLayout(workflow, kind, "scene") !== null;
            return {
              kind,
              ...(kind === "scenario"
                ? {}
                : {
                    portrait: async () => (await characters.portrait(characterId, "full"))?.bytes,
                  }),
              instructions: layoutScene
                ? MOSS_GROUP_SCENE
                : SCENE_METAPROMPTS[workflow.family][kind],
              text: (portrait) => scenePrompt(source, portrait, workflow.family, layoutScene),
            };
          },
          cacheKey: body.cacheKey,
          ratio: c.var.user.calibration.get(model) ?? 1,
          send,
          signal,
        });
      });
    },
  );
}
