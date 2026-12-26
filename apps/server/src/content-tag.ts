/**
 * The response header naming an export by its bytes. A tab that kept a file
 * for a second tap asks whether it is still the current one (web
 * signin/download.ts). Not an `ETag`: that would invite the browser to keep
 * the answer, which nothing but a current portrait may be (PRINCIPLES.md 1).
 */
export const CONTENT_TAG_HEADER = "X-Ephemera-Content";
