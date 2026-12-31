import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Never inline files as data: URLs. The content security policy allows only our own origin.
  build: { target: "es2023", assetsInlineLimit: 0, modulePreload: { polyfill: false } },
});
