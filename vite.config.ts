import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// https://vite.dev/config/
export default defineConfig({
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
});
