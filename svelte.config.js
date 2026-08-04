import adapter from "svelte-adapter-bun";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    csrf: {
      trustedOrigins:
        process.env.NODE_ENV === "production"
          ? [process.env.ORIGIN ?? "http://localhost:3000"]
          : ["*"],
    },
    adapter: adapter({
      development: process.env.NODE_ENV !== "production",
    }),
  },
};

export default config;
