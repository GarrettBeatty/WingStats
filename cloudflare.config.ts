import { bindings, defineConfig, defineContainer, defineWorker, exports, triggers } from "cf/config";

// Python OCR service (unchanged ScoreBird image). Started on demand by /api/parse.
const scorebird = defineContainer({
  name: "wingstats-scorebird",
  image: { dockerfile: "./scorebird-service/Dockerfile" },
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
