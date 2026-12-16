import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  root: "src/ui",
  build: {
    outDir: "../../plugin/dist/ui",
    emptyOutDir: true,
    rollupOptions: {
      input: "src/ui/index.html",
    },
  },
});
