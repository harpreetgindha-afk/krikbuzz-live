import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./style.css";

createRoot(document.getElementById("root")!).render(<App />);

// The service worker (web/public/sw.js) keeps a copy of the page, so it opens with no network.
// Not while developing: there it would keep showing an old copy of the code.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register("/sw.js").then(async () => {
    const worker = (await navigator.serviceWorker.ready).active;
    const files = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>("script[src], link[rel=stylesheet]")];
    worker?.postMessage(files.map((file) => ("src" in file ? file.src : file.href)));
  });
}
