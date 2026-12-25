import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Two builds from one codebase:
 *   npm run build          → dist/index.html        (the website, single file)
 *   npm run build:desktop  → dist-desktop/desktop.html (the desktop build, single file)
 * The desktop entry mounts the same editor with a window menu (File / View / Settings).
 */
export default defineConfig(({ mode }) => {
  const desktop = mode === 'desktop';
  return {
  plugins: [react(), tailwindcss(), viteSingleFile()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  // Bind to all interfaces and accept the sandbox preview host.
  server: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: true,
    // Published single-file builds are copies of dist and must not trigger page reloads.
    watch: { ignored: ["**/docs/**", "**/dist/**", "**/standalone.html"] },
  },
  preview: { host: "0.0.0.0", allowedHosts: true },
  build: desktop ? { outDir: "dist-desktop", rollupOptions: { input: "desktop.html" } } : {},
  };
});
