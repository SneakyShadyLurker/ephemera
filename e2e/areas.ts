/**
 * What each part of the product is made of and which browser specs prove it.
 * A change runs the specs of the areas that own its files and nothing more:
 * the type checker and the unit tests answer for the code that uses them.
 * A path belongs to every area with a matching prefix. Source no area names
 * (the API client, the query cache, shared logic of the web app, the server's
 * assembly, persistence, shared test support) takes the whole suite.
 */
interface Area {
  source: readonly string[];
  specs: readonly string[];
}

const web = (...paths: string[]) => paths.map((path) => `apps/web/src/${path}`);
const server = (...paths: string[]) => paths.map((path) => `apps/server/src/${path}`);
const core = (...paths: string[]) => paths.map((path) => `packages/core/src/${path}`);
const support = (...paths: string[]) => paths.map((path) => `e2e/support/${path}`);

export const AREAS = {
  chat: {
    source: [
      ...web("chat/", "routes/index.tsx", "model-call.ts", "tracked-stream.ts"),
      ...server("generation.ts", "held.ts", "map-stream.ts", "reasoning.ts", "streams.ts"),
      ...server("tokens.ts", "upstream", "usage.ts"),
      ...core("chat", "prompt/", "tokens.ts", "usage.ts"),
    ],
    specs: [
      "chat-features.spec.ts",
      "chat.spec.ts",
      "hostile.spec.ts",
      "layout.spec.ts",
      "prompt.spec.ts",
      "restart.spec.ts",
      "retention.spec.ts",
      "story-scroll.spec.ts",
    ],
  },
  cast: {
    source: [
      ...web("cast/", "chat/Cast.tsx", "chat/cast-"),
      ...server("cast.ts", "object-", "persistence/cast-sheets.ts"),
      ...core("cast/"),
      ...support("cast"),
    ],
    specs: ["cast-retention.spec.ts", "cast.spec.ts"],
  },
  characters: {
    source: [
      ...web("characters/", "portraits/", "sheet/", "routes/characters.$id.tsx"),
      ...web("components/import-report.tsx"),
      ...web("routes/characters.index.tsx"),
      ...server("cards.ts", "characters.ts", "images.ts", "png.ts"),
      ...server("persistence/characters.ts", "persistence/portrait"),
      ...core("card/", "native-files.ts"),
    ],
    specs: ["autosave.spec.ts", "characters.spec.ts", "hostile.spec.ts", "layout.spec.ts"],
  },
  personas: {
    source: [
      ...web("personas/", "routes/personas."),
      ...server("personas.ts", "persistence/personas.ts"),
      ...core("persona.ts"),
    ],
    specs: ["hostile.spec.ts", "layout.spec.ts", "personas.spec.ts"],
  },
  presets: {
    source: [
      ...web("presets/", "routes/presets."),
      ...server("presets.ts", "persistence/presets.ts"),
      ...core("preset/"),
    ],
    specs: ["hostile.spec.ts", "layout.spec.ts", "presets.spec.ts"],
  },
  creator: {
    source: [
      ...web("creator/", "sheet-art/", "routes/characters.create.tsx"),
      ...web("components/draft-leave-guard.tsx"),
      ...server("art.ts", "creator"),
      ...core("creator/"),
      ...support("sheet-art.ts"),
    ],
    specs: [
      "creator-retention.spec.ts",
      "creator.spec.ts",
      "layout.spec.ts",
      "restart.spec.ts",
      "sheet-art.spec.ts",
    ],
  },
  rework: {
    source: [
      ...web("rework/", "routes/characters.rework.tsx", "components/draft-leave-guard.tsx"),
      ...server("creator.ts"),
      ...core("creator/rework/"),
      ...support("rework", "collection-rework"),
    ],
    specs: ["rework-collection.spec.ts", "rework-retention.spec.ts", "rework.spec.ts"],
  },
  lorebook: {
    source: [
      ...web("lorebook/", "lorebooks/", "routes/lorebooks.", "routes/characters.$id_.lorebook"),
      ...web("components/import-report.tsx"),
      ...server("lorebooks.ts", "persistence/lorebooks.ts"),
      ...core("lorebook/"),
      ...support("lorebook-files.ts"),
    ],
    specs: ["layout.spec.ts", "lorebook.spec.ts", "lorebooks.spec.ts", "retention.spec.ts"],
  },
  events: {
    source: [
      ...web("events/", "chat/EventsSheet.tsx"),
      ...server("events.ts", "persistence/events.ts"),
      ...core("events/"),
    ],
    specs: ["events.spec.ts", "retention.spec.ts"],
  },
  memory: {
    source: [
      ...web("memory/", "chat/Memory", "chat/memory-", "chat/RememberEnding.tsx"),
      ...web("routes/characters.$id_.memory"),
      ...server("memory.ts", "persistence/memories.ts"),
      ...core("memory/"),
      ...support("memory"),
    ],
    specs: ["layout.spec.ts", "memory-retention.spec.ts", "memory.spec.ts"],
  },
  album: {
    source: [
      ...web("album/", "routes/characters.$id_.album"),
      ...server("album.ts", "persistence/album.ts"),
      ...core("album/"),
      ...support("album.ts"),
    ],
    specs: ["album.spec.ts", "pictures-retention.spec.ts"],
  },
  pictures: {
    source: [
      ...web("workflows/", "chat/Scene", "chat/scene-", "chat/PhotoOffer.tsx", "chat/photo-offer"),
      ...web("chat/PersonPicture.tsx", "chat/PassagePicture.tsx", "chat/picture-workflow.ts"),
      ...server("art.ts", "comfyui/", "scene.ts", "workflows.ts", "persistence/workflow"),
      ...core("scene/", "workflow/"),
      ...support("scene.ts", "workflow"),
      "packages/core/test-fixtures/workflows/",
    ],
    specs: ["pictures-retention.spec.ts", "scene.spec.ts", "workflows.spec.ts"],
  },
  figure: {
    source: [
      ...web("figure/", "routes/characters.$id_.figure"),
      ...web("chat/Stage.tsx", "chat/character-view.tsx", "settings/ChatViewPicker.tsx"),
      ...server("figure.ts", "persistence/figure-profiles.ts"),
      ...core("figure/"),
      ...support("figure.ts"),
    ],
    specs: ["figure-portrait.spec.ts", "figure-studio.spec.ts", "figure.spec.ts"],
  },
  settings: {
    source: [
      ...web("settings/", "palettes/", "routes/settings.tsx", "app/PalettePicker.tsx"),
      ...server("catalog.ts", "palettes.ts", "settings.ts"),
      ...server("persistence/palettes.ts", "persistence/settings.ts"),
      ...core("models.ts", "palettes.ts", "settings.ts"),
    ],
    specs: ["layout.spec.ts", "settings.spec.ts"],
  },
  signin: {
    source: [
      ...web("signin/", "app/build.ts", "app/chunk-error.ts", "app/preload.ts"),
      ...web("app/router-package.ts", "app/UpdateFloat.tsx"),
      ...server("boundary.ts", "identity.ts", "shell.ts", "user.ts"),
    ],
    specs: ["csp.spec.ts", "retention.spec.ts", "signin.spec.ts"],
  },
  design: {
    // What only draws: the frame around the screens, the shared controls, the stylesheet.
    source: [
      ...web("app/EmptyState.tsx", "app/Header.tsx", "app/KeptScroll.tsx", "app/Nav"),
      ...web("app/NoticeCard.tsx", "app/Screen.tsx", "app/ThemeSwitch.tsx", "app/glide.ts"),
      ...web("app/motion", "app/view-transition.ts", "assets/", "components/Frontispiece.tsx"),
      ...web("components/icons.tsx", "components/illustration.tsx", "components/lamplight.tsx"),
      ...web("components/ui/", "styles.css"),
    ],
    specs: ["design.spec.ts", "layout.spec.ts", "story-scroll.spec.ts"],
  },
} as const satisfies Record<string, Area>;

export type SpecName = (typeof AREAS)[keyof typeof AREAS]["specs"][number];

/** Every spec file, by the areas above. */
export const SPECS: readonly string[] = [
  ...new Set(Object.values(AREAS).flatMap(({ specs }): readonly string[] => specs)),
].sort();
