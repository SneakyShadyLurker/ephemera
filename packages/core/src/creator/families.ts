/*
 * The image-model families a workflow belongs to, each with its own art
 * metaprompt wording: Krea 2, MOSS Image, MiniMax H3 Image, Ideogram and General for
 * any other model. Kept in its own module so browser bundles that only validate
 * family names never pull the server's metaprompt text in.
 */
export const ART_FAMILIES = ["krea2", "moss", "h3", "ideogram", "general"] as const;
export type ArtFamily = (typeof ART_FAMILIES)[number];
