import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { loadPrices } from "./lib/pricing";
import "./index.css";

// Los precios llegan antes de dibujar: así el primer costo que se muestra ya usa la tabla del backend.
loadPrices().finally(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
