import React from "react";
import { createRoot } from "react-dom/client";
import { ModelSetupScreen } from "../components/model-setup/kit/ModelSetupScreen.tsx";

const initialCatalog = {
  servers: [{
    kind: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    reachable: true,
    models: [{ id: "fake-model:old-cloud", loaded: false, vision: false, thinking: true, cloud: true }],
  }],
  defaultModel: null,
  checkedAt: 1,
};

const updatedCatalog = {
  servers: [{
    kind: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    reachable: true,
    models: [
      { id: "fake-model:new-cloud", loaded: false, vision: false, thinking: true, cloud: true },
      { id: "fake-model:old-cloud", loaded: false, vision: false, thinking: true, cloud: true },
    ],
  }],
  defaultModel: null,
  checkedAt: 2,
};

let catalogReads = 0;
let started: any = null;
let polls = 0;

const client: any = {
  supportsLoadedSentinel: false,
  catalog: async () => {
    catalogReads += 1;
    return catalogReads >= 2 ? updatedCatalog : initialCatalog;
  },
  cliStatus: async () => [],
  listSaved: async () => [],
  saveChoice: async () => ({ status: "saved" }),
  saveSecret: async () => {},
  ollamaStatus: async () => ({ running: true, version: "0.40.22", baseUrl: "http://127.0.0.1:11434" }),
  ollamaSignInStart: async () => ({ status: "no-signin", url: null, detail: "", pid: null }),
  ollamaSignInPoll: async () => null,
  ollamaSignInCancel: async () => null,
  ollamaPullStart: async (baseUrl: string, model: string) => {
    started = { id: 1, baseUrl, model, status: "running", detail: "downloading", completed: 50, total: 100 };
    return started;
  },
  ollamaPullPoll: async () => {
    polls += 1;
    return polls >= 2 ? { ...started, status: "done", detail: "Model pulled successfully." } : { ...started, completed: 75 };
  },
  ollamaPullCancel: async () => ({ ...started, status: "cancelled", detail: "" }),
};

createRoot(document.getElementById("root")!).render(<ModelSetupScreen client={client} appName="Rigwell" />);
