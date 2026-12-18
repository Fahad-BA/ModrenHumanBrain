import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "client",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../dist/client",
    emptyOutDir: true,
  },
  server: {
    // The client imports shared pure modules from ../server/src
    // (markers.ts, icons.ts) so client and server can never disagree.
    fs: { allow: [".."] },
    proxy: {
      "/actions": "http://localhost:8787",
    },
  },
});
