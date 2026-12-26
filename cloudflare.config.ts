import { bindings, defineConfig, defineContainer, defineWorker, exports, triggers } from "cf/config";

// Python OCR service. Started on demand by /api/parse. Pinned to an image that's
// already in Cloudflare's registry: rebuilding it on every deploy meant pushing a
// large layer that often timed out, which left the bot on its old version.
// To ship changes in scorebird-service/ or ScoreBird, see "Updating ScoreBird" in the README.
const scorebird = defineContainer({
  name: "wingstats-scorebird",
  image: {
    reference:
      "registry.cloudflare.com/1150d7d85d522a8543581437d81254e0/wingstats-scorebird@sha256:d440a204f445d217367728949670e1e46a6ca5a8e819606fa493ca2f9329ac8e",
  },
  instanceType: "basic", // 1 GiB: OpenCV + Tesseract + sklearn
  maxInstances: 2,
});

// discord.py bot, kept running by the cron trigger below.
const discordBot = defineContainer({
  name: "wingstats-discord-bot",
  image: { dockerfile: "./discord-bot/Dockerfile" },
  instanceType: "lite", // 256 MiB
  maxInstances: 1,
});

export default defineConfig({
  worker: defineWorker({
    name: "wingstats",
    entrypoint: "./worker/index.ts",
    compatibilityDate: "2026-12-24",
    compatibilityFlags: ["nodejs_compat"],
    observability: { enabled: true },
    domains: ["wingstats.beatty.codes"],
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ name: "wingstats" }),
      SCOREBIRD: bindings.durableObject({ worker: "wingstats", exportName: "ScoreBird" }),
      DISCORD_BOT: bindings.durableObject({ worker: "wingstats", exportName: "DiscordBot" }),
      SITE_BASE_URL: bindings.text("https://wingstats.beatty.codes"),
      DISCORD_BOT_TOKEN: bindings.secret(),
      BOT_API_KEY: bindings.secret(),
      GIPHY_API_KEY: bindings.secret(),
    },
    exports: {
      ScoreBird: exports.durableObject({ storage: "sqlite", container: scorebird }),
      DiscordBot: exports.durableObject({ storage: "sqlite", container: discordBot }),
    },
  }),
  containers: [scorebird, discordBot],
});
