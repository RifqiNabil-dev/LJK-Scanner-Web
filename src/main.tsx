import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import { Analytics } from "@vercel/analytics/react";
import "./index.css";
import App from "./App.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      enableSystem={false}
      storageKey="ljk-theme"
      disableTransitionOnChange
    >
      <App />
      <Analytics />
    </ThemeProvider>
  </StrictMode>
);
