import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

// bundled fonts (D58), unless the server says to use the device's fonts only
if (document.querySelector<HTMLMetaElement>('meta[name="hiroba-fonts"]')?.content !== "system") void import("./fonts.ts");

createRoot(document.getElementById("root")!).render(<App />);
