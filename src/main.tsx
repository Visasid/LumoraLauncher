import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/app.css";
import "./styles/launch.css";
import "./styles/glass.css";
import "./styles/soundtrack.css";
import "./styles/gamepad.css";
import "./styles/update.css";
import "./styles/statistics.css";
import "./styles/settings.css";
import "./styles/visual.css";
import "./styles/import.css";
import "./atmosphere/scene.css";
import "./atmosphere/editor.css";

createRoot(document.getElementById("root")!).render(<App />);
