/**
 * Ephemera renders Markdown with raw HTML disabled (PRINCIPLES.md 3) and never
 * passes `defaultRehypePlugins.raw` to Streamdown. Aliasing `rehype-raw` here
 * keeps Streamdown's identity check intact while keeping `parse5` and its HTML
 * entity tables out of the Markdown bundle.
 */
export default function rehypeRawDisabled() {}
