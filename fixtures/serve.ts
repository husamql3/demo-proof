// Fixture app for tests: the projects page plus a slow API call (3s) to exercise wait shortening.
import { join } from "node:path";

export const serve = (port = 0) =>
  Bun.serve({
    port,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/api/refresh") {
        await Bun.sleep(3000);
        return Response.json({ count: 9 });
      }
      if (pathname === "/" || pathname === "/projects") return new Response(Bun.file(join(import.meta.dir, "app.html")));
      return new Response("not found", { status: 404 });
    },
  });

if (import.meta.main) console.log(`fixture app on ${serve(Number(process.argv[2] ?? 4173)).url}`);
