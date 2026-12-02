/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "system-ui", "Segoe UI", "sans-serif"],
        mono: ["JetBrains Mono", "Cascadia Code", "Consolas", "monospace"],
      },
      colors: {
        ink: { 950: "#07080c", 900: "#0b0d14", 850: "#10131c", 800: "#151926", 700: "#1e2333", 600: "#2a3045", 500: "#3b4360" },
        model: "#8b7cff",
        tool: "#2dd4bf",
        pause: "#fbbf24",
        bad: "#f87171",
        good: "#4ade80",
      },
      boxShadow: {
        glow: "0 0 0 1px rgba(139,124,255,.35), 0 0 24px rgba(139,124,255,.25)",
      },
    },
  },
  plugins: [],
};
