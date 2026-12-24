import type { SceneItem } from "./scene-slice.ts";

/** What a picture is called, under it and wherever it opens: `name` until its card was read. */
export function captionOf({ request }: SceneItem, name = ""): string {
  if (request.person !== undefined) return `Portrait of ${request.person.name}`;
  const who = request.written?.name ?? name;
  return request.photo === undefined ? `Scene with ${who}` : `Photo of ${who}`;
}
