import { defineConfig } from "vite";
import vinext from "vinext";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [
    vinext(),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
      // Local dev runs the ScoreBird and Discord bot containers in Docker.
      // Set NO_CONTAINERS=1 to work on the site and API without Docker (parsing won't work).
      containers: !process.env.NO_CONTAINERS,
    }),
  ],
});
