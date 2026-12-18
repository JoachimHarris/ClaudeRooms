import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
// Self-hosted fonts (bundled by Vite — no CDN, works offline / in the packaged
// app per ADR-0010). Inter for UI, JetBrains Mono for code and Claude output.
import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/700.css";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");

createRoot(container).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
