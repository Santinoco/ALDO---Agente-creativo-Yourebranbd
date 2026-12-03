/** @type {import('tailwindcss').Config} */
// Estilo de yourebrand.com.ar: fondo claro, tinta casi negra, rojo de marca
// como único acento, Raleway Black para títulos y Montserrat para el texto.
// Los paneles del observatorio usan el gris carbón de la sección oscura del sitio.
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Montserrat", "ui-sans-serif", "system-ui", "sans-serif"],
        display: ["Raleway", "Montserrat", "ui-sans-serif", "sans-serif"],
        mono: ["JetBrains Mono", "Cascadia Code", "Consolas", "monospace"],
      },
      colors: {
        brand: {
          red: "#d30805",
          redHover: "#b10604",
          ink: "#272626",
          paper: "#f7f9f9",
          line: "#e4e6e6",
          muted: "#6b6969",
          soft: "#eef1f1",
        },
        // Escala carbón (paneles oscuros): 900 es el fondo de la sección oscura del sitio.
        ink: { 950: "#1b1a1a", 900: "#272626", 850: "#2f2e2e", 800: "#363535", 700: "#424141", 600: "#525151", 500: "#6b6969" },
        // Colores de la traza. El rojo de marca es el modelo; el resto solo distingue datos.
        model: "#ef3b36",
        tool: "#f2efe9",
        pause: "#f5b82e",
        bad: "#fb8a4c",
        good: "#3ecf7a",
      },
      boxShadow: {
        glow: "0 0 0 1px rgba(211,8,5,.25), 0 8px 24px rgba(211,8,5,.25)",
        card: "0 1px 2px rgba(39,38,38,.04), 0 8px 24px rgba(39,38,38,.06)",
      },
    },
  },
  plugins: [],
};
