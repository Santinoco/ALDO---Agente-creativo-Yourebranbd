import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// El front corre en su propio puerto y habla con la API por un proxy: el
// navegador ve un solo origen, así no hace falta CORS en el backend.
// Todo lo que empieza con /api se reenvía a FastAPI sin el prefijo.
export default defineConfig(({ mode }) => {
  // "." es la carpeta del front: así no hacen falta los tipos de Node (process.cwd()).
  const env = loadEnv(mode, ".", "");
  const target = env.API_URL || "http://127.0.0.1:8000";
  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ""),
        },
      },
    },
  };
});
