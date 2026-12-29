import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { detectRuntimeInfo } from "./runtimeMode";
import { openVoyageRepository } from "./storage/repository";
import { VoyageApplication } from "./workspace";
import "./styles.css";

declare global {
  interface Window {
    pelorusBridge?: ReturnType<VoyageApplication["createBridgeFacade"]>;
  }
}

async function bootstrap() {
  const runtime = await detectRuntimeInfo();
  const repo = await openVoyageRepository({ sessionOnly: runtime.sessionOnly });
  const app = await VoyageApplication.open(repo);
  window.pelorusBridge = app.createBridgeFacade();

  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("Missing #root mount element");
  createRoot(rootEl).render(
    <StrictMode>
      <App app={app} runtime={runtime} />
    </StrictMode>,
  );
}

void bootstrap();
