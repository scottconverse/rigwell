import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Composer, type ComposerSettings } from "../components/Composer.tsx";

const params = new URLSearchParams(location.search);
const models = [
  { id: "fake-local", displayName: "Fake Local" },
  { id: "fake-cloud", displayName: "Fake Cloud" },
  { id: "fake-long", displayName: "Fake Long Model Name 1234 local" },
  ...(params.get("state") === "unavailable" ? [{ id: "fake-broken", displayName: "Fake Broken", unavailable: true, disabledReason: "command is missing" }] : []),
];

function App() {
  const initial = params.get("model") === "fake-long" ? "fake-long" : "auto";
  const [settings, setSettings] = useState<ComposerSettings>({ modelId: initial, reasoningEffort: "high", interactionMode: "auto", autonomyLevel: "medium" });
  const [sent, setSent] = useState("");
  const [opened, setOpened] = useState(0);
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      <div className="home">
        <div className="home-inner">
          <Composer settings={settings} models={models} busy={false} autoAvailable
            onChange={(patch) => setSettings((cur) => ({ ...cur, ...patch }))} onModelPickerOpen={() => setOpened((n) => n + 1)}
            onSend={(text) => setSent(text)} onStop={() => {}} />
          <output id="sent" style={{ display: "none" }}>{sent}</output>
          <output id="opened" style={{ display: "none" }}>{opened}</output>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
