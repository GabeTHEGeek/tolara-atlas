import React from "react";
import ReactDOM from "react-dom/client";
import EngApp from "./EngApp.js";
// The eng board shares the PM site's global sheet (theme variables, the
// map, the tags) plus its own layout rules.
import "../styles.css";
import "./eng.css";
import { applySavedTheme } from "../theme.js";
import { startAnalytics } from "../analytics.js";

applySavedTheme();
startAnalytics();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <EngApp />
  </React.StrictMode>,
);
