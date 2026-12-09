import type { Page } from "@playwright/test";
import { decodeArtFrames } from "../../packages/core/src/creator/art-stream.ts";

/** Decode the art stream's frames as the tab received them: its PNGs, by index. */
export async function artImages(body: Buffer): Promise<Buffer[]> {
  const images: Buffer[] = [];
  async function* chunks() {
    yield body;
  }
  for await (const event of decodeArtFrames(chunks())) {
    if (event.type === "image") images[event.index] = Buffer.from(event.png);
  }
  return images;
}

/**
 * Intercepts an art or scene stream route, records each completed body and its
 * decoded PNGs, and fulfills the route with the untouched response.
 */
export async function recordArtStream(page: Page, urlPattern: string) {
  const bodies: Buffer[] = [];
  const batches: Buffer[][] = [];
  let contentType: string | undefined;
  await page.route(urlPattern, async (route) => {
    const response = await route.fetch();
    const body = await response.body();
    contentType = response.headers()["content-type"];
    bodies.push(body);
    batches.push(await artImages(body));
    await route.fulfill({ response, body });
  });
  return { bodies, batches, contentType: () => contentType };
}
