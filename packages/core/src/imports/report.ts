import { z } from "zod";

/** What an import kept as it was, changed on the way and left out, in words. Content-free: no untrusted text is interpolated. */
export const importReportSchema = z.object({
  kept: z.array(z.string()),
  changed: z.array(z.string()),
  skipped: z.array(z.string()),
});
export type ImportReport = z.infer<typeof importReportSchema>;

export const emptyImportReport = (): ImportReport => ({
  kept: [],
  changed: [],
  skipped: [],
});
