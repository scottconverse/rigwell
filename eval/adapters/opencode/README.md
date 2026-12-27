# OpenCode comparison adapter

A stream-jsonrpc adapter that lets Rigwell's `eval compare` drive the OpenCode
agent engine. It is an evaluation tool, not part of Rigwell's runtime. The root
package does not depend on OpenCode and CI never makes a model request.

## Setup

```
cd eval/adapters/opencode
bun install --frozen-lockfile
bun run typecheck
bun test
```

The adapter uses the pinned `@opencode/sdk` package and runs on Bun. Its
`bun.lock` is committed so a comparison always uses the same SDK.

## Comparison settings

Add an `opencode` block to the private Rigwell settings file selected by
`comparison.settingsPath`. The file also holds the Rigwell side's model profile,
so keep it outside Git.

```json
{
  "customModels": [
    {
      "model": "<server model id>",
      "displayName": "Local-Model-0",
      "provider": "generic-chat-completion-api",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "maxContextLimit": 65536,
      "maxOutputTokens": 8192,
      "reasoningEffort": "high"
    }
  ],
  "opencode": {
    "providerID": "ollama",
    "baseURL": "http://127.0.0.1:11434/v1",
    "modelMap": { "custom:Local-Model-0-0": "<server model id>" },
    "contextLimit": 65536,
    "maxOutputTokens": 8192
  }
}
```

`modelMap` keys are Rigwell model ids and values are the model id the OpenCode
provider must request. `contextLimit` and `maxOutputTokens` are declared instead
of discovered, so both harnesses send the same limits. The adapter disables
OpenCode's builtin skill and browser plugins, so the reference starts with no
skills. It writes an isolated OpenCode config and database under a temporary
directory, or under `opencode.dataDir` when set. Set
`RIGWELL_OPENCODE_EVENT_LOG` to a private path outside the repository to keep
its JSONL event log; without it the log lives in the temporary data directory
and is removed with it.

The comparison command is:

```json
"command": ["bun", "<absolute path>/eval/adapters/opencode/src/main.ts"]
```

## Protocol mapping

- `assistant_text_delta` carries main-session text. Subagent text is not
  forwarded.
- `session_token_usage_changed` carries per-step deltas for the main session,
  matching Rigwell's own notification. The closing
  `cumulativeTokenUsage` includes every session, including subagents, matching
  Rigwell's inclusive total.
- OpenCode output and reasoning tokens are both counted as output, and cache
  writes are counted as input, to match Rigwell's token vocabulary.
- Permission requests are rejected. Forms are cancelled; a question form is
  reported as cancelled, and any other form fails the turn. The adapter never
  waits for a person.
- A failed turn sends `agent_turn_completed` with a Rigwell failure reason.

Both harnesses emit usage notifications only for their top-level session, so
neither reports per-subagent request counts. A comparison report must say so
when subagents run.

## Tests

`bun test` uses a fake host and a fake SDK module; no server or provider is
contacted. The optional `test/real-sdk.test.ts` runs only when
`RIGWELL_REAL_SDK_TEST=1` and points the real SDK at a local OpenAI-compatible
test server. It is not part of CI.
