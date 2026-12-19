/**
 * Ephemera renders Markdown with explicit `rehypePlugins` that never include
 * `defaultRehypePlugins.harden` (all links and images are made inert in
 * `rehypeInert`, PRINCIPLES.md 3). Aliasing `rehype-harden` keeps it out of
 * the Markdown bundle.
 */
export function harden() {
  return () => {};
}
