import { createApp } from "./app";
import type { Env } from "./env";
import { verifyGoogleIdToken } from "./lib/google";
import { requestDb } from "./lib/db";
import { runDailyJob } from "./services/dues";

const app = createApp({ verifyGoogleToken: verifyGoogleIdToken });

export default {
  fetch: app.fetch,

  // Cron (wrangler.jsonc "triggers"): raise (or re-split) the current quarter's dues.
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      runDailyJob({ ...env, DB: requestDb(env.DB) }).then(
        (r) => console.log(`dues ${r.quarter}: created ${r.created}${"skippedReason" in r && r.skippedReason ? ` (${r.skippedReason})` : ""}`),
        (e: Error) => console.error(`dues job failed: ${e.message}`),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
