import { createRoot } from "react-dom/client";
import { Lab } from "./Lab.tsx";

const root = document.getElementById("root");
if (import.meta.env.DEV && root) createRoot(root).render(<Lab />);
