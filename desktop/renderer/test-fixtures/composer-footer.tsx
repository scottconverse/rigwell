import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Composer, type ComposerSettings } from "../components/Composer.tsx";

const models = [
  { id: "fake-local", displayName: "Fake Local" },
  { id: "fake-cloud", displayName: "Fake Cloud" },
  { id: "fake-long", displayName: "Fake Long Model Name 1234 local" },
];

function App() {
  const initial = new URLSearchParams(location.search).get("model") === "fake-long" ? "fake-long" : "auto";
  const [settings, setSettings] = useState<ComposerSettings>({ modelId: initial, reasoningEffort: "high", interactionMode: "auto", autonomyLevel: "medium" });
  const [sent, setSent] = useState("");
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      <div className="home">
        <div className="home-inner">
          <Composer settings={settings} models={models} busy={false} autoAvailable
            onChange={(patch) => setSettings((cur) => ({ ...cur, ...patch }))}
            onSend={(text) => setSent(text)} onStop={() => {}} />
          <output id="sent" style={{ display: "none" }}>{sent}</output>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
