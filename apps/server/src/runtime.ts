/**
 * The Bun flags every start of the built server uses: the image's entry
 * point, `./ephemera` and the e2e suite. The server parses cards and model
 * output, so its process refuses `eval`, `new Function` and any code that is
 * neither Bun's own nor one of the program's files. Zod then parses without
 * generated code, as it does in the browser.
 */
export const SERVER_FLAGS = ["--disallow-code-generation-from-strings=strict"] as const;
