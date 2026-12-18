import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv, Deps } from "./env";
import { isAdmin, loadUser } from "./lib/auth";
import { dbTiming, requestDb } from "./lib/db";
import { errorHandler } from "./lib/errors";
import { ipHasher, sameOriginWrites, securityHeaders } from "./lib/security";
import adminRoutes from "./routes/admin";
import authRoutes from "./routes/auth";
import joinRoutes from "./routes/join";
import matchRoutes from "./routes/matches";
import moneyRoutes from "./routes/money";
import peopleRoutes from "./routes/people";
import userRoutes from "./routes/users";

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();

  app.use("/api/*", async (c, next) => {
    c.set("deps", deps);
    // A per-request database handle that reads the club's settings only once.
    const db = requestDb(c.env.DB);
    c.env = { ...c.env, DB: db };
    const started = Date.now();
    await next();
    // Standard Server-Timing header (visible in the browser's dev tools): how
    // long the Worker waited on the database, and how long it took in total.
    // Admins only: it's a diagnostic, and outsiders learn nothing from it.
    if (!isAdmin(c.get("user") ?? null)) return;
    const t = dbTiming(db);
    const parts = [
      ...(t ? [`db;desc="${t.trips} trips, slowest ${t.slowestMs}ms";dur=${t.waitedMs}`] : []),
      `app;dur=${Date.now() - started}`,
    ];
    try {
      c.res.headers.append("Server-Timing", parts.join(", "));
    } catch {
      // Some responses have immutable headers; timing is only a diagnostic.
    }
  });
  app.use("/api/*", securityHeaders);
  app.use("/api/*", ipHasher);
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => c.json({ code: "too_large", message: "Request is too large." }, 413),
    }),
  );
  app.use("/api/*", sameOriginWrites);
  app.use("/api/*", loadUser);

  app.route("/api", authRoutes);
  app.route("/api", joinRoutes);
  app.route("/api", userRoutes);
  app.route("/api", peopleRoutes);
  app.route("/api", matchRoutes);
  app.route("/api", moneyRoutes);
  app.route("/api", adminRoutes);

  app.all("/api/*", (c) => c.json({ code: "not_found", message: "No such API route." }, 404));
  // Anything else is the React app (normally served before the Worker runs).
  app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

  app.onError(errorHandler);
  return app;
}
