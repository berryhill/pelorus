import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { openVoyageRepository } from "./storage/repository";
import { VoyageApplication } from "./workspace";
import "./styles.css";

declare global {
  interface Window {
    pelorusBridge?: ReturnType<VoyageApplication["createBridgeFacade"]>;
  }
}

async function bootstrap() {
  const repo = await openVoyageRepository();
  const app = await VoyageApplication.open(repo);
  window.pelorusBridge = app.createBridgeFacade();

  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("Missing #root mount element");
  createRoot(rootEl).render(
    <StrictMode>
      <App app={app} />
    </StrictMode>,
  );
}

void bootstrap();
