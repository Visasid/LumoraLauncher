import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/app.css";
import "./styles/launch.css";
import "./styles/glass.css";
import "./styles/soundtrack.css";
import "./styles/gamepad.css";

createRoot(document.getElementById("root")!).render(<App />);
