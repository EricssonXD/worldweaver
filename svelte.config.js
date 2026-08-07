import adapter from "svelte-adapter-bun";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    // Origin validation runs at request time so runtime-configured origin lists work.
    csrf: { trustedOrigins: ["*"] },
    adapter: adapter({
      development: process.env.NODE_ENV !== "production",
    }),
  },
};

export default config;
