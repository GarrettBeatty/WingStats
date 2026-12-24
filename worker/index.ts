/**
 * Worker entry: serves the Next.js app (vinext) and hosts the two Containers.
 *
 * - ScoreBird: the Python OCR service, started on demand by /api/parse and
 *   put to sleep after a few idle minutes.
 * - DiscordBot: the discord.py bot, which must stay connected to Discord.
 *   A cron trigger pings it every few minutes so it never goes idle.
 */
import { Container, getContainer } from "@cloudflare/containers";
import handler from "vinext/server/fetch-handler";

// `Env` (D1, container namespaces, secrets) is generated from cloudflare.config.ts
// into .cloudflare/types by `cf workers types`.
type ContainerNamespace<T extends Container> = DurableObjectNamespace<T>;
type CtorArgs = ConstructorParameters<typeof Container<Env>>;

export class ScoreBird extends Container<Env> {
  defaultPort = 8000;
  sleepAfter = "5m";
}

export class DiscordBot extends Container<Env> {
  defaultPort = 8080; // the bot's small health server
  sleepAfter = "15m"; // the cron below pings every 5 minutes, so this never elapses

  constructor(...[ctx, env]: CtorArgs) {
    super(ctx, env);
    this.envVars = {
      PYTHONUNBUFFERED: "1",
      DISCORD_BOT_TOKEN: env.DISCORD_BOT_TOKEN,
      BOT_API_KEY: env.BOT_API_KEY,
      GIPHY_API_KEY: env.GIPHY_API_KEY ?? "",
      SITE_BASE_URL: env.SITE_BASE_URL,
      API_BASE_URL: `${env.SITE_BASE_URL}/api`,
    };
  }
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return handler.fetch(request, env, ctx);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Starts the bot if it isn't running, and renews its idle timer if it is.
    const bot = getContainer(env.DISCORD_BOT as unknown as ContainerNamespace<DiscordBot>, "bot");
    ctx.waitUntil(
      bot.fetch("http://bot/health").then(
        (r) => console.log(`discord bot health: ${r.status}`),
        (e) => console.error("discord bot health check failed", e),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
