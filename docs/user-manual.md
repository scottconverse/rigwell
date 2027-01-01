# Rigwell user manual

For **Rigwell 0.9.1** across **Windows x64**, **macOS arm64**, and **Linux x64**. See the [0.9.1 release notes](release-0.9.1.md) for everything new and how it was verified. Rigwell is a local workspace for AI-assisted coding: a desktop app, terminal interface, headless CLI/ACP bridge, and agent service, with persistent Workstreams, Missions, repository tools, PR review and auto-fix, local auto-model routing, and multi-tab browser preview. You choose the model connection. Your machine runs the coordination service; a cloud model still receives the context sent to it.

This manual covers first use, everyday work, nontechnical review, technical operation and architecture. Feature-specific reference guides are linked where more configuration detail is useful.

**Workstream review recovery.** When a member runs out of output before a tool call, Rigwell asks it to take the next concrete action. A repeated cap before tool progress marks the turn failed and can wake the lead.

**Workstream Next handoffs.** In 0.4.2, a signed-in lead waiting in a Rigwell coordination tool receives the full message body with the event. See [Workstream timing and recovery](workstreams.md#limits-and-recovery) for what happens when a client is using its own tools.

## Choose your starting point

| You want to... | Start here |
| --- | --- |
| Install Rigwell and complete a first task | [New-user guide](#new-user-guide) |
| Review work without learning the command line | [Nontechnical-user guide](#nontechnical-user-guide) |
| Coordinate multiple coding agents | [Workstreams](#workstreams) |
| Run a planned, staged body of work | [Missions](#missions) |
| Use the terminal, SDK or configuration files | [Technical-user guide](#technical-user-guide) |
| Understand the components and trust boundaries | [Architecture](#architecture) |
| Recover from a problem | [Troubleshooting and recovery](#troubleshooting-and-recovery) |

## New-user guide

### What you need

Use a supported Windows, Linux or macOS computer, a folder containing your project, and access to a model. Git and ripgrep support repository and search tools. Desktop installers carry Rigwell's runtime; opening the installed app does not require separately installing Bun or Node.

Choose one model connection:

- **A signed-in official coding client:** Rigwell can use installed Anthropic or OpenAI coding clients. Sign in through the official client first. The client owns subscription authentication, refresh and native coding tools; Rigwell manages sessions and coordination. Availability depends on the account and provider.
- **A direct API:** configure a supported provider and its credential. API usage can be billed separately from a chat subscription.
- **A local endpoint:** run a compatible local Chat Completions server and select an installed model. Your computer must have enough memory for that model and the project tools.

Do not paste credentials into a chat or a repository file. Use Settings and the credential store. See [account and model connections](auth.md) for the exact connection formats and native-client permission differences.

### Install and open

Download **Rigwell 0.9.1** for your platform and keep the release's checksum information with the installer:

| Platform | Download & installation | Trust & signing |
| --- | --- | --- |
| Windows x64, 0.9.1 | [rigwell-setup-0.9.1-x64.exe](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-setup-0.9.1-x64.exe): run the NSIS setup executable, choose the install folder, and open Rigwell from its shortcut. | Every program file and installer plugin is Authenticode-signed by Scott Converse with a trusted timestamp for Smart-App-Control-clean installation without SmartScreen warnings. |
| macOS arm64, 0.9.1 | [Rigwell-0.9.1-arm64.pkg](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/Rigwell-0.9.1-arm64.pkg): double-click the `.pkg` installer to install `Rigwell.app` into `/Applications`. | Signed with Developer ID certificates, Apple-notarized, and stapled so Gatekeeper verifies it cleanly with no bypass steps or scary warnings. |
| Linux x64, 0.9.1 | [rigwell-0.9.1-x86_64.AppImage](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-0.9.1-x86_64.AppImage) or [rigwell-0.9.1-amd64.deb](https://github.com/scottconverse/rigwell/releases/download/v0.9.1/rigwell-0.9.1-amd64.deb): install the `.deb` with `sudo apt install`, or make the AppImage executable and run it. | Signed AppImage updates are verified against the embedded release public key before replacement, with built-in rollback. |

On Windows, use Properties > Digital Signatures to confirm the Scott Converse publisher. On macOS, you can optionally verify the package with `pkgutil --check-signature` and `xcrun stapler validate`. See the [installation guide](install.md) for platform details and rollback instructions.

### Connect your model

1. Open Rigwell. An empty profile displays **Connect a model**.
2. Choose **Set up models** for the guided page described in [Set up models](#set-up-models), or choose **Configure a model** to add a custom model by hand in Settings.
3. For a supported subscription-client profile, select **Signed-in official client** and choose the matching provider. The client must already be installed and signed in. A custom executable path is available when automatic discovery does not find it.
4. For an API or local server, enter the provider, model identifier and endpoint where required. Keep credentials in the credential store or an environment reference.
5. Save the profile, return to the workspace and select it for your session.

Model identifiers are supplied by your provider or local server. Rigwell does not grant access to a model merely because a profile can be saved. A sign-in option without a registered client is shown as unavailable; use an existing official-client profile or a supported direct connection rather than guessing another application's client ID.

### Set up models

The Set up models page finds and connects models for you. Open it with the **Set up models** button on Home, with **Connect a model** on the sidebar Finish setup card, or with **Model setup** in the Settings list. Each pick you save becomes an ordinary custom model, so you can edit or remove it later in Settings > Custom Models.

The page has three groups.

**Subscription sign-ins.** Rigwell shows whether Claude Code and Codex are installed and signed in.

1. To sign in, choose **Sign in to Claude Code** or **Sign in to Codex**. The card shows a link and, for Codex, a one-time code with **Copy code**. Open the link, finish the sign-in in your browser and return to Rigwell. The link runs out after a time limit that the card shows. **Cancel** stops the sign-in.
2. When the card shows **Ready**, pick a model in **Models this sign-in brings**, or choose **Other model** and type the exact model name. Then choose **Use this model**.
3. **Test** sends one short request with that client.

The Ollama card shows whether Ollama is running and signed in. Its sign-in is optional; you need it only for Ollama Cloud models. Ollama prints a link; open it to finish.

**Local & self-hosted.** Rigwell looks for LM Studio (port 1234), Ollama (ports 11434 and 11435) and llama.cpp (port 8080) on this computer and lists their chat models. Choose **Use this one** beside a model to save it. The first request can load the model and take a minute. **Refresh** looks again. For Ollama, type a full model name and tag in **Model name and tag** and choose **Pull / update** to download a new model or update an existing one; **Update** beside a model pulls that tag again. Progress is shown and can be cancelled, and the list refreshes when the pull finishes. Cloud models are marked as spending credits and can still be selected. A server that does not answer shows **Could not reach**.

**API connection.** Use this for any service with an OpenAI-compatible API.

1. Enter a **Connection name** and the **Base URL**. Add the **API key** if the service needs one.
2. Choose **Discover models** to list the service's models, then choose one in **Discovered models**. If the service lists none, type the **Model id**.
3. **Test connection** sends one short request. **Save connection** saves it.

The key is kept in the credential store, not in the settings file, and is not shown again after you save. A saved key is sent only to the base URL it was saved with. Discover and Test do not follow redirects; if the service moved, enter its final address. Each call stops after a time limit.

A model that is already saved shows **Already saved.** Models that Rigwell uses now are marked **This app uses this**. **Test all connections** checks every sign-in again and looks for local servers again.

Limits: "Use whatever model is loaded" is not offered, so pick a model by name. A saved local model is listed under its display name, with its version or variant tag from the API model name when it has one. When a connection gets a new key, the old key stays in the credential store. See the [0.5.2 release notes](release-0.5.2.md).

#### Reasoning effort on llama-server

When you set a reasoning effort for a custom or local model served by llama-server (llama.cpp) through the OpenAI-compatible `generic-chat-completion-api` backend, Rigwell reads `GET <server root>/props` for the chat template's accepted effort levels. With those levels known, **off** or **none** sends `reasoning_effort: "none"`, and a level the template rejects is sent as the nearest accepted level on `minimal < low < medium < high < xhigh < max`, ties going higher (for example `medium` becomes `high` on a Qwen4 template). The probe stops after 1.5 seconds and never fails a turn, and the result is cached per server. Other servers (OpenAI-compatible cloud APIs, Ollama, LM Studio, older llama-server builds that do not report these levels) are unchanged.

#### Waiting in line on a local server

A local server with a limited number of slots makes later requests wait until a slot is free. Rigwell does not treat that wait as a stalled stream. It waits up to `llmQueueWaitTimeout` milliseconds (settings key, default 15 minutes) for the server to start the request, then counts the usual response time limit from the server's first reply. If the server never starts the request, the error says so: "The local server did not start this request within N min (all slots busy?)". These rules apply to servers on this computer or your local network only; Anthropic, OpenAI, Google, Bedrock and cloud services such as OpenRouter keep the normal wait for the response. If your own server has a public name, set `llmQueueWaitEndpoints` to `"all-custom"` in settings to apply the rule to every custom endpoint. When the server identifies itself as llama-server, Rigwell also asks for prompt progress, and the chat status shows "Reading prompt N%" while it works through a long prompt.

### Check your session profile and effort

Before sending a task, check the model profile below the message box. Select the intended profile in the composer and check the adjacent **Reasoning** control if the task specifies an effort level. A model name in the prompt describes a requirement for the agent to follow. The composer selection controls which profile executes the turn. Model menus add the version or variant tag from the API model name after the display name, so two builds with different dated or quantized tags stay distinct.

For future sessions, change **Model** in **Settings > Session Defaults**. For the current session, use its composer. Use **Tab** and **Shift+Tab** to move between controls. In the desktop composer, **Ctrl+Alt+M** toggles Spec mode and **Ctrl+Alt+R** cycles reasoning effort.

If work has already started on the wrong profile, interrupt the turn and wait for it to become idle. Check what it already did, then select the intended profile and effort before sending another request. For a clean Workstream run, start a fresh session if the first attempt already created a proposal or changed the workspace.

### Open a project safely

Choose the project folder before starting work. A Git repository is preferable because it makes changes and recovery easier to inspect. Save or commit work you want to preserve before a broad editing task.

Rigwell can ask whether you trust a folder. Trust permits project-controlled instructions, settings, hooks and extensions to load. Trust repositories you know; inspect unfamiliar repositories before enabling their executable configuration. Folder trust is separate from approval of an individual edit or command.

### Complete your first task

Start with a small, observable request:

> Read this project and explain how to run its tests. Do not edit files yet.

Read the response and check its file references. Then ask for a bounded change:

> Fix the validation error in this form. Keep the public behavior unchanged, add an appropriate regression check, and show me the diff and test result.

Use planning/spec mode when you want a plan first. Keep autonomy conservative until you understand the repository and model connection. Review permission requests before accepting them: check the target folder, command and likely effect. Answer questions in the prompt panel so the agent can continue.

Approving a plan, or starting a session from a spec handoff, keeps that plan active after approval. Before the agent reports the work as done, it calls the Converge tool, which writes a convergence report beside the spec mapping each part of the plan to what changed and how it was verified. If any part is missing, the agent keeps working instead of reporting success.

When the turn finishes, inspect the changed files, run results and remaining limitations. A confident answer is not proof that a build or test ran. Open Review to inspect the actual changes before committing or publishing.

## Nontechnical-user guide

You can describe an outcome and review results without writing shell commands. You still decide what the agent may change and whether the result is acceptable. Work with a repository owner when a request involves credentials, deployment or important data.

### Describe the result, not just the activity

A useful request identifies the problem, the desired behavior and how you will recognize success. For example:

> On the contact form, submitting an empty email currently shows an unclear error. Make the message explain what to enter. Show the exact text before changing it, then demonstrate the result and report any checks you could not run.

For a larger task, ask for a plan with checkpoints. State whether the agent may edit, run commands, contact an external service or publish. If you only want an explanation, say so.

### Understand requests for approval

- **Trust:** allows project configuration and instructions to participate in the session.
- **Permission:** approves a particular operation or permission scope. Read the operation rather than accepting by habit.
- **Question:** asks you to choose behavior or supply missing information.
- **Workstream or Mission proposal:** approves a plan for coordinated work. Read the goal, steps, workspace and limits.
- **Push, pull request or review submission:** writes to a remote service. Check the branch, destination and text before confirming.

Cancel when the operation differs from what you intended. Clarify the task in the conversation. Higher autonomy permits more actions without individual prompts; it does not establish that the agent's choices are correct. Subscription clients use their own native tool permissions, which differ from direct-adapter execution. In 0.4.2, unresolved Claude command approvals reach Rigwell's permission panel with the workspace and requested operation. Choose allow once or cancel; this does not change global client permissions. A native deny rule still applies. See [native permissions](auth.md#signed-in-coding-clients).

### Review without reading every line of code

Ask for a plain-language change summary, screenshots or reproducible steps where relevant, the tests actually run and the known limitations. In Review, look for unexpected files, unrelated changes, credentials and changed configuration. Ask the agent to explain anything you do not recognize. For code correctness, obtain appropriate technical review rather than relying only on the model's self-assessment.

You can interrupt an active turn. Saved sessions can be resumed later. A stopped turn may already have changed files; inspect the workspace before retrying. Never assume interruption rolls changes back.

## Everyday workspace

The list pages (Mission Control, Workstreams, Inbox, Analytics, Academy, Wiki, Review, Automations) now use cards, pill-shaped status badges and underline tabs.

Menus, dialogs and the command palette (Ctrl+K) have a new look; they work the same way.

### Sessions, files and terminal

The Home screen shows the Rigwell mark and asks **What should we work on?** (in mission mode, **What should the mission do?**). Type your request in the message box. The machine, folder and **Worktree** choices are now under the message box, so you pick where the work happens right below where you describe it.

The sidebar shows `New Session`, `Automations`, `Search` and `Mission Control`. `More` opens the other pages: Inbox, Workstreams, Review, Machines, Import session, Sync, Plugins, Wiki, Analytics and Evaluations. `Search` (`Ctrl+K`) finds every page, every Settings page and your sessions. Below the buttons the sidebar has three sections: `Pinned` (when you have pinned sessions), `Workstreams` (Beta) and `Projects`. `Pinned` lists the sessions you pinned so you can find them quickly. `Workstreams` lists the Workstreams that are running or paused. `Projects` groups your sessions by folder; click a folder name to fold or unfold it, and use its `+` to start a session there. The `Filter projects` button (three dots) opens the sidebar filters for last activity, project and grouping. `Add folder` (the folder button) adds a project folder. The buttons at the top of the window go `Back`, go `Forward`, and hide or show the sidebar. Rigwell remembers the sidebar choice the next time it starts. The gear button at the bottom of the sidebar opens Settings. In Settings, type in `Find a setting` to find a page by its name or by an option on it, such as `theme` or `tokens`. Settings that are on or off are now switches: click the switch to turn the setting on or off. The Appearance page shows three theme cards, System, Light and Dark; click a card to pick the theme.

A session records a conversation and its activity in a selected working folder. Use clear tasks and continue the same session when its context is relevant. Resume an existing session rather than repeating its work blindly; fork when you want an independent conversation based on an earlier one.

Send and Stop are now icon buttons in the message box; they are in the same place and use the same keys. The Tools panel and session menu buttons are icons at the top right of the session.

Press `Up` in an empty message box to bring back your last message. Keep pressing `Up` for older messages in this session, and `Down` to move forward again. Past the newest message, `Down` returns what you had typed before. Typing an edit ends the history and starts again from that text.

The side pane provides files, a terminal, a **multi-tab browser**, side chat and agents. Use Files to inspect the current folder and Review to compare changes. The embedded browser supports multiple independent tabs and **automatic localhost discovery**, which detects running local dev servers on your machine so you can preview your app with one click. A terminal command runs real code with the selected machine's permissions. Inspect command effects before authorizing installation, deletion or deployment.

**Multi-window and split-pane tiling.** You can open multiple independent Rigwell windows (for example, one per project or Workstream) and tile panes side by side inside a window using the split-pane layout (`SplitView`), resizing panes to view a conversation next to files, review diffs, or a terminal.

**Language setting (8 locales).** Open **Settings > General** to switch the desktop interface among 8 languages: English (`en`), Japanese (`ja` / 日本語), Korean (`ko` / 한국어), German (`de` / Deutsch), French (`fr` / Français), Spanish (`es` / Español), Italian (`it` / Italiano), and Polish (`pl` / Polski).

The `Agents` tab lists the Workstream members and Mission workers of the session. Each row shows the full name, the status, the current step and the running time. Click `Details` to see the tokens, cost, branch and allowed files.

Each session in the sidebar shows `Working`, `Waiting for you` or `Idle`. A pinned session shows a pin icon. When a Workstream runs or is paused, it shows in the `Workstreams` section; when none are running, that section says `No workstreams running`. Click a Workstream to open it. Archived and finished Workstreams do not show there.

To delete a session, right-click it in the sidebar, use the session menu, or use `Delete` in Settings > Session Management. Confirm in the dialog. The session and its history are removed from this computer, and this cannot be undone. Stop the agent first: a running session cannot be deleted. Files in your working folder and any git worktree are left in place.

When the model asks a question or needs approval, use the prompt controls in the session. Inbox and Workstream attention can help find work waiting on you. The displayed activity and transcript are evidence of reported execution; use actual files, command output and external readbacks to confirm results.

Two or more tool calls in a row fold into one line, such as `Activity · 31 events`. Click the line to open or close the list. A group stays open while one of its tools runs, and when a tool fails. During a turn, the status line names the current step, such as `Running 1 command` or `Making 1 file change`.

You can send a message while the agent works. The message goes to a `Waiting` list above the input, and moves into the transcript when the agent takes it. Press `Enter` to add it to the end of the list. Press `Ctrl+Enter` to deliver it after the current tool step. Neither key stops the agent. Only `Stop` or `Esc` stops it. A stop ends the current turn only, so the agent then takes the next waiting message.

Each waiting message has three buttons. `Edit` takes the message off the list and puts its text back in the message box. `Delete` takes it off the list, and the agent never sees it. `Steer now` delivers it after the current tool step, the same as `Ctrl+Enter`; a `Next step` tag then shows on the message. A message the agent is already writing cannot be edited or deleted.

When your last message scrolls out of view, a copy stays at the top of the transcript. Click it to jump back to the message. The transcript also shows a time line, such as `Today 2:14 PM`, after 30 minutes without activity or when the day changes. Older sessions that have no stored time show no time line.

Each agent reply has a `Copy` button that copies the reply as Markdown text, and each code block has its own `Copy` button that copies just the code. The button shows `Copied` for two seconds. If the copy fails, the button shows `Copy failed` and the error. Every other Copy in the app, such as `Copy session id` in the session menu, `Copy` on the theme colors and `Copy diagnostics` in Settings and `Copy code` on a sign-in card, uses the same system clipboard and says `Copy failed` with the reason instead of claiming it copied.

Press `Ctrl+F` (`Cmd+F` on macOS) in a session to find text in the chat. A find bar opens at the top with a text box, an `N of M` count, and `Previous` and `Next` buttons; `Enter` goes to the next match, `Shift+Enter` to the previous one, and `Esc` closes the bar. Matches are highlighted, and the current match is highlighted more strongly and scrolled into view. The search ignores upper and lower case.

When you scroll up away from the bottom of the chat, a round `Jump to latest` button shows near the bottom. Click it to scroll smoothly back to the newest message; the chat then stays at the bottom. The button hides when you are at the bottom.

Hover over one of your own messages, or tab to it, to see three small buttons. `Edit` opens the message in a box; `Send` removes that message and everything after it, then sends the changed text. `Rewind` asks for confirmation, removes the message and everything after it, and puts its text back in the message box so you can change it and send it again. `Fork from here` starts a new session with the messages before that one, and puts the message's text in its message box. Both dialogs have a checkbox, off by default, to also undo file changes made after that message. After a rewind, Rigwell tells you how many messages were removed and which files were restored. These buttons are disabled while the agent is working; stop it first. The session menu at the top also has `Fork session`, which copies the whole conversation into a new session.

### Voice dictation

The microphone button in the message box turns speech into text (shortcut `Ctrl+Shift+D`). **Whistle**, the speech-to-text engine built into Rigwell, is on by default and works offline. The first time you dictate, the button installs the engine and its model (about 18 MB) once, then starts recording. You can also press **Download now** on **Settings > Voice dictation** and watch it finish. Pick a language or leave **Auto**. A recording longer than about 28 seconds is split into pieces and joined back into one transcript.

If you already use your own speech-to-text program, choose **Local command**; to send audio to a server, choose **Remote endpoint**. Choosing **Off** keeps the microphone button and its setup explanation. An existing install with no working backend is moved to Whistle once so dictation works without setup; after that, whatever you choose is kept.

### Workstreams

To start a Workstream from a template, click `+` next to `Workstreams` in the sidebar. Your role picks which template cards show, and `Show all cards` lists every template. Pick your role and a template, or `Or begin with a blank workstream`. Give it a name, choose the working folder, and click `Create workstream`. Rigwell opens a new session with the first message filled in. Click Send. The lead session proposes the plan, and no member starts before you approve it.

![Workstream start page with the Sales role picked](https://scottconverse.github.io/rigwell/assets/workstream-templates.png)

See the [Workstreams reference](workstreams.md) for member controls, delivery priorities, budgets and recovery.

A Workstream is persistent coordination around a goal. A lead session can propose a plan, then manage reusable member sessions, messages, listeners and shared progress. Members can use isolated Git worktrees so separate tasks have separate branches and files.

1. Ask the lead for a Workstream with a specific goal, member roles, acceptance checks and budget.
2. Review the proposal. Reject or edit it when the scope is wrong. Members must not start from an unapproved proposal.
3. Open **Workstreams** to inspect the roster, member state and messages. Open a member transcript for detail.
4. Use **Message** to give direction. Delivery priority controls when a message is offered; an active member may need to reach a turn boundary.
5. Answer member questions and permission prompts. Pause or interrupt when you need control back.
6. Review each member's branch and checks before integrating its work. Archiving is a separate action; review any cleanup confirmation.

A proposal can also approve an integration branch, exact commands for each member, optional full shell, and validators. Scoped members branch from the integration branch. `SyncAgent` merges the integration branch into an idle member's worktree. `MergeAgent` runs the validators in that member worktree, then merges the member into the integration branch. Neither tool pushes. Validators do not run again after the merge.

If you reload or reconnect a session view while its Workstream proposal is waiting, 0.4.2 restores that pending prompt while the daemon and session remain alive. Open the same session and answer the restored proposal instead of submitting another request. Cancelling a proposal prevents a late answer from creating it. An interrupted or restarted daemon can end an in-flight proposal; saved Workstreams and members have their own recovery lifecycle.

For subscription-client members, Rigwell carries native coordination call/result receipts into subsequent invocations so the lead can retain member identities and handoffs. Members still need explicit roles, file ownership and integration checks.

Token, cost and wall-time limits can pause further work. Cost may be unpriced for subscription or local execution; a zero or absent estimate is not a measured monetary charge. A Workstream coordinates agents, but does not guarantee conflict-free code or an accepted pull request.

Example request:

> Propose a Workstream to improve the onboarding guide. Use one writer and one verifier in separate worktrees. The verifier should check commands and links. Bring both results back for review, and do not push.

For a Workstream with a required lead profile, [check the lead profile and reasoning level](#check-your-session-profile-and-effort) before requesting a proposal. Review the member profile IDs and worktree assignments in the proposed plan before accepting it, then confirm the active profiles in the roster.

The workstream page has a Shared files section. It lists each file in the shared folder with its version and who saved it last. Open a file to see every version, view an old version, or restore it. A restore adds a new version. See [Shared file history](workstreams.md#shared-file-history).

**Workstream Tasks & PR Auto-Fix.** Workstreams include structured task tracking (create, assign, dependencies, and status updates across local and SSH members) and **PR Auto-Fix** workflows that inspect failing pull-request checks and review comments, prepare targeted fixes in an isolated worktree, and wait for your confirmation before pushing.

### Missions

Use a Mission for a larger plan with staged execution and validation. Review the proposed features, boundaries and checks before starting. Mission readiness reports can identify missing tools or unrun checks; a readiness warning is not proof of failure or success.

During execution, inspect progress, questions and validation results. Use handoff information to understand unresolved work. A paused or interrupted mission is incomplete until its remaining outcomes are verified. Resume deliberately after reviewing the working directory. See [mission readiness](mission-readiness.md).

#### Run workers at the same time

Open `Settings > Missions` and set `Workers at once` from 1 to 4. The default is 1. With 1, a mission works in your folder, one feature at a time. A remote machine always runs 1 worker.

Above 1, each worker gets its own code copy (a git worktree). Rigwell runs two features together only when neither depends on the other (`dependsOn`) and their file areas (`fileAreas`) do not overlap. A feature with no file areas runs alone. Each worker must commit its work.

Rigwell merges finished features one at a time into a separate branch named `rigwell/mission-<id>`. Your own branch does not change. When the mission completes, review that branch and merge it yourself. Validators run alone, on the merged code. After a worker's work is merged, Rigwell removes that worker's worktree and branch. It never removes one that still has uncommitted or unmerged work.

If a merge has a conflict, Rigwell stops that feature, keeps its branch, and asks for your attention. Rigwell never resolves a conflict silently. If one worker has a problem, the running workers finish their current feature, no new worker starts, and the mission asks for your attention. `Pause` stops all workers at once.

Spend limits apply to every worker. Rigwell checks the limit before each model request, but a request already running can finish above it. With 4 workers, up to 4 requests can finish above the limit.

### Branches, review and pull requests

Use an isolated worktree for work that should not disturb an existing checkout. Review tracks the actual repository snapshot. A changed head may require reloading the review before submitting it.

Creating a PR requires confirmation of the branch, base, title and body before any push. Canceling that approval does not push. Rigwell can display PR state and checks across **GitHub, GitLab, Bitbucket, and Azure DevOps** (`Settings > Code Providers`); worktrees with an open PR are excluded from automatic branch cleanup. Review also provides **PR Layer Manifests** (grouping large diffs into ordered architectural layers) and **moved-code diff** detection (highlighting only genuine edits inside relocated code blocks). Remote review comments and approval actions also require confirmation. See [review](review.md).

### Automations, Inbox and delegation

Automations run a saved task using its configured folder, schedule, model and permissions. The Automations page opens with a banner that explains what automations are for, followed by a **Start from a template** section with a card for each ready-made template. Click a card to set that template up. Creating an automation does not itself prove a run occurred. Review the saved instructions and schedule, then inspect run history. Pause unwanted work rather than deleting its recovery evidence.

The templates dialog has 16 ready-made templates. They report only: they do not change files, post messages or open pull requests. Templates that use a connector need that connector's tools set to always allow for the folder, because unattended runs cannot ask.

The templates dialog also has a `CI workflows` tab: Pull Request Review, QA Checks, Docs Refresh and Security Sweep. Choosing one opens a new session with the setup message filled in. The agent sets up the job as a local automation; it runs on this computer while the Rigwell service runs, not in GitHub Actions. Nothing is installed until you approve it.

Local event triggers can accept configured GitHub/CI, Slack and chained events. **Continuous Session Goals** let recurring loops and automations track multi-run objectives across iterations until completion criteria are met, while **Automation Memory** retains structured notes and findings between runs so scheduled jobs carry context forward. Slack and Teams delegation require the respective service registrations and credentials. They do not become operational solely because the feature exists in Rigwell. Inbox records events and routes you to the associated work. Email alerts require explicitly configured SMTP. See [automations](automations.md), [event triggers](automation-triggers.md), [delegation](delegation.md) and [Inbox](inbox.md).

### Models, connectors and plugins

Select the model appropriate to the task and your data requirements. A local endpoint keeps inference on the machine you configure; a remote endpoint receives model context. Changing a model may change cost, speed, tool behavior and account limits. You can also configure the **Local Auto-Model Router** (model ID `auto`), which scores your candidate models per turn with a lightweight classifier, chooses the cheapest qualifying model, keeps the rest as ordered fallbacks, and reports estimated savings in **Analytics**.

Connectors add external tools and resources through MCP. Review a server's origin, requested credentials and access before connecting. OAuth setup is server-dependent. The catalog supplies configuration; it is not an assurance that every listed server is safe or currently available. Plugins can add skills and configuration; inspect their source and permissions. Until setup is complete, the sidebar shows a Finish setup card with the next step: connect a model, start your first session in a project folder, then connect your tools. The card hides when all three are done. See [connectors](connectors.md) and [plugins](plugins.md).

### Knowledge, learning and evaluations

Wiki tools build and search local project knowledge. Academy provides local tutorials and practice checks. Analytics reads locally recorded usage; unpriced execution remains unpriced. The Analytics page also shows four badges (First Steps, Regular, Long Haul, Weekend Builder). They count your own sessions on this machine, not automation runs, subagents, forks, workstream members, mission workers or evaluation trials. Time is active time; a pause of more than 30 minutes ends a stretch. Settings > Usage shows bars for your daily and monthly spend limits and, where a provider reports them, its request and token limits with reset times in local time. A provider that reports nothing shows "Not available from this provider"; Rigwell never estimates these limits. Local review, triage and QA services use ordinary session and automation engines.

Evaluations displays saved runs, per-task evidence and same-task outputs side by side. Import CSV/JSONL datasets, then explicitly start trials through the CLI. A rubric requires a selected judge; a failed command check still fails overall. The current Stax option is explicitly mapped CSV conversion with unverified export compatibility. A hosted Stax option is next-version work. See [evaluations](evaluations.md), [wiki](wiki.md), [Academy](academy.md), [Analytics](analytics.md) and [local services](local-services.md).

### Other machines, sync and phone access

Machines uses configured SSH access and a bootstrapped remote Rigwell service. Verify the host identity and selected working folder before running work. Fleet controls can update, restart or stop those services. Real remote-host acceptance depends on your network and credentials.

Sync is off until configured. Select a private Git remote or supported shared folder and the data types to transfer. Sync does not transfer repository checkouts, credentials or native-client logins. Imported work stays inactive until explicitly restored; examine copies and backups before handing off ownership.

Phone access is opt-in. It uses a selected network interface, certificate identity and one-time pairing. Treat a pairing code as access to the configured service, verify the identity and revoke devices you no longer use. Network reachability and physical-device notification behavior depend on your setup. See [machines](machines.md), [sync](sync.md), [sharing](sharing.md) and [phone access](phone.md).

## Technical-user guide

### Run from source

Use Bun 1.4.4, Git and ripgrep. Desktop development additionally uses Node 22 and its npm dependencies. Packaged desktop installation is a separate path and does not automatically make a global `rigwell` CLI command available.

```powershell
git clone https://github.com/scottconverse/rigwell.git
cd rigwell
bun install
bun src/cli/main.ts --help
bun src/cli/main.ts eval tasks
```

From the source checkout, prefix the following CLI examples with `bun src/cli/main.ts` in place of `rigwell`. Examples using `rigwell` assume you have installed or linked the CLI yourself. See [desktop development](desktop.md) for starting Electron from source.

### CLI and TUI essentials

```text
rigwell --cwd <repository>
rigwell exec --cwd <repository> "Explain the test setup without changing files"
rigwell exec --cwd <repository> --auto low "Fix the failing validation test"
rigwell exec --cwd <repository> --use-spec "Plan the settings migration"
rigwell exec --cwd <repository> -f prompt.md -w fix-validation
rigwell exec --cwd <repository> -o json "Summarize recent changes"
rigwell exec --cwd <repository> --input-format stream-json --output-format stream-json
rigwell exec --cwd <repository> --output-format acp
rigwell exec --cwd <repository> --list-tools
rigwell exec --cwd <repository> --only-tools Read,Grep,MCP:github "Inspect open issues"
rigwell exec --cwd <repository> --append-system-prompt "Prefer minimal diffs." "Fix lint"
rigwell exec --cwd <repository> --resume
rigwell exec --cwd <repository> --resume <session-id> "Continue the remaining checks"
rigwell exec --cwd <repository> --fork <session-id> "Explore another approach"
rigwell daemon --no-automations
```

The interactive terminal UI is the default command. Use `/help` for the available commands, `/review` for review and `/pr` for PR state/actions. The CLI help documents explicit machine, model, autonomy, trust and transport options. Do not enable unsafe permission skipping as a routine setup step.

#### Headless output/input modes, tool selectors & prompt flags

- **Output formats (`-o, --output-format`):** `text` (default), `json` (single JSON result with final text, session ID, tool activity, and usage), `stream-json` (NDJSON event stream), `stream-jsonrpc` (NDJSON JSON-RPC), and `acp` (Agent Client Protocol stdio bridge for editor/orchestrator integration).
- **Input formats (`--input-format`):** `stream-json` for multi-turn NDJSON prompt streaming and `stream-jsonrpc` for JSON-RPC control.
- **Tool filtering:** `--list-tools` prints available built-in and MCP tools and exits. `--only-tools`, `--add-tools`, and `--remove-tools` accept comma-separated tool IDs as well as `MCP:<server>` and `MCP:<server>/<tool>` selectors.
- **Prompt, file & worktree controls:** `-f, --file <path>` reads the prompt from a file; `--append-system-prompt <text>` and `--append-system-prompt-file <path>` extend the system prompt; `-w, --worktree [name]` executes in an isolated Git worktree; `--disable-builtin-skills` disables built-in skills for that run.

#### Standalone CLIs: `doctor`, `mcp`, and `loop`

```text
rigwell doctor [--json] [--verbose] [--timeout <ms>] [--checks <list|all>]
rigwell mcp list|add|remove|auth|permissions [options]
rigwell loop create|list|pause|resume|cancel [options]
```

- **`rigwell doctor`:** Runs environment and installation diagnostics across runtime, Git, ripgrep, credentials, configured models, daemon connectivity, MCP servers, and worktrees.
- **`rigwell mcp`:** Lists, adds, removes, authenticates, and sets tool permissions for MCP servers without opening the desktop app.
- **`rigwell loop`:** Creates, lists, pauses, resumes, and cancels recurring automation loops and Continuous Session Goals from the command line.

#### Agent tools, routing, goals & code providers

- **`WebSearch` and `GenerateDroid`:** Built-in agent tools for permission-gated web search (`WebSearch`) and generating custom agent/droid definitions from natural-language specifications (`GenerateDroid`).
- **Workstream Tasks & PR Auto-Fix:** Workstreams expose structured task tools (usable by local and remote SSH members) and PR Auto-Fix workflows that inspect CI failures and review comments in an isolated worktree before requesting push confirmation.
- **Continuous Session Goals & Automation Memory:** Multi-run objectives tracked across scheduled iterations, backed by per-automation memory that persists findings between runs.
- **Local Auto-Model Router (`auto`):** Configure `router` candidates and a small `classifierModel` in `settings.json` and select model ID `auto`. Per request, Rigwell scores candidates, picks the cheapest model meeting the quality threshold, preserves remaining candidates as ordered fallbacks, and records routing reasons and estimated savings in Analytics.
- **Code Providers:** Configure GitHub, GitLab, **Bitbucket**, and **Azure DevOps** in `Settings > Code Providers` (storing tokens in the credential store) for PR state, review, PR Layer Manifests, moved-code diff, and PR Auto-Fix.

### Configuration and credentials

Default data lives under `~/.rigwell`; `RIGWELL_HOME` selects an explicit home. `settings.json` contains model profiles and agent defaults. Project configuration is loaded according to trust rules. Use named local profiles to separate projects or roles without copying credentials.

```text
rigwell profile create work "Work"
rigwell --profile work auth status
rigwell credential set <credential-name>
rigwell credential delete <credential-name>
```

The credential-set command reads the value from stdin. Avoid a secret literal in shell history. API profiles can refer to `keychain:<name>` or supported environment references. Windows uses current-user Credential Manager where supported and an owner-private fallback when required. Native-client subscriptions keep their credentials in their own official-client stores.

Generic OAuth flows support registered clients, PKCE/device flow where offered, refresh and sign-out. A working OAuth implementation is not an app registration or provider entitlement. See [authentication](auth.md), [local profiles](local-profiles.md), [policy](policy.md), [spend limits](spend-limits.md) and [fallback models](fallback-models.md).

### Evaluation and qualification

```text
rigwell eval tasks
rigwell eval run --task <task-name> --model <profile-id>
rigwell eval compare --config <private-comparison-config.json>
rigwell eval history
rigwell eval report --since 7d
rigwell eval export --run <run-id> --format jsonl --out <results.jsonl>
```

Task folders contain a prompt, fresh repository fixture, budget and grader. Comparisons require explicit equivalent profile mappings and three trials per side. Keep task contracts, model choice, effort and budgets stable during a comparison. Retain failures and distinguish fake-service checks, real model execution, installed behavior and final delivery.

Rubric judges are optional and use a separate model selection. Their tokens and cost are recorded separately. Subscription/local totals are not cash prices unless pricing is explicitly supplied. Current release evidence does not establish universal model-family quality or every account's entitlements. See [eval engine](eval.md) and [Evaluations](evaluations.md).

### SDK and protocol

The TypeScript SDK exposes session creation, execution, cancellation and daemon connections. NDJSON JSON-RPC uses the `rigwell.` method prefix. Desktop clients use a preload boundary and authenticated loopback daemon connections; direct process clients can use stdio.

Implement request handlers for real user approval and questions when building a client. A client without an approver must not manufacture user approval. Handle disconnects, cancellation, partial file changes and terminal outcomes. Do not replay native coding invocations automatically after an uncertain failure. See [clients and SDK](clients.md) and the protocol specification.

### Backup, restore and upgrades

Pause work before copying its data. Back up repositories and Rigwell profile data separately. Repositories contain code and branches; the profile contains sessions, definitions and other coordination data. Credential stores and official-client logins require their own recovery mechanisms and are not portable just because a profile folder is copied.

The `Updates` button stays at the top right of the window. Click it to check for a new version; while checking it reads `Checking...`, and when one is available it reads `Update available`. Click again to download. The button shows `Downloading`, then `Restart to install`. Rigwell installs only after you click `Restart to install`. If the button shows `Update failed` or `Update refused`, point to it to read the reason, or click it to try again. The app also checks again in the background every four hours. File > Check for Updates runs the same steps.

Keep the previous installer and a profile backup before upgrading. A binary rollback does not undo data migrations or agent edits. Linux AppImage rollback restores the retained previous application after confirmation. Windows rollback reinstalls a retained signed installer; inspect the profile before resuming work. See [release updates](release-updates.md).

## Architecture

### System components

```mermaid
flowchart TB
    User["User and approvals"]
    Desktop["Electron desktop (Multi-window + Split-pane + Multi-tab browser)"]
    Terminal["CLI, TUI, doctor, mcp and loop"]
    ACP["ACP, JSON-RPC and TypeScript SDK clients"]
    Daemon["Local authenticated daemon"]
    Session["Session orchestration"]
    Work["Workstreams (Tasks + PR Auto-Fix) and Missions"]
    Goals["Continuous Session Goals and Automation Memory"]
    Router["Local Auto-Model Router"]
    Tools["Repository, WebSearch, GenerateDroid and MCP tools"]
    Providers["Code providers (GitHub, GitLab, Bitbucket, Azure DevOps)"]
    Adapters["Model adapters"]
    Local["Local model endpoint"]
    Cloud["Provider API"]
    Native["Signed-in official coding client"]
    Store["Local profiles, transcripts and Savings Analytics"]
    User --> Desktop
    User --> Terminal
    Desktop --> Daemon
    Terminal --> Daemon
    ACP --> Daemon
    Daemon --> Session
    Daemon --> Work
    Daemon --> Goals
    Work --> Session
    Goals --> Session
    Session --> Tools
    Session --> Providers
    Session --> Router
    Router --> Adapters
    Adapters --> Local
    Adapters --> Cloud
    Adapters --> Native
    Session --> Store
    Work --> Store
    Router --> Store
```

Desktop is a multi-window, split-pane user interface (localized in 8 languages, with a multi-tab browser and localhost dev-server discovery) over the same local daemon used by CLI, TUI, ACP, JSON-RPC, and SDK clients. It includes a bundled Bun runtime for the daemon. A Session owns conversation state, turn lifecycle, tool coordination, and usage. Workstreams (with Tasks and PR Auto-Fix), Missions, and Continuous Session Goals with Automation Memory persist their state locally. When `auto` is selected, the Local Auto-Model Router evaluates candidates before dispatching to model adapters and records savings in Analytics. Repositories remain ordinary files and Git worktrees.

### Direct and subscription execution

```mermaid
flowchart LR
    S[Rigwell Session] --> Choice{Execution profile}
    Choice --> Direct[Direct model adapter]
    Direct --> Call[Model response and tool requests]
    Call --> Gate[Rigwell permissions and tools]
    Gate --> S
    Choice --> Client[Official coding client]
    Client --> NativeTools[Client native coding tools]
    NativeTools --> Activity[Activity and final result]
    Activity --> S
    Client <--> Bridge[Request-scoped MCP coordination bridge]
    Bridge <--> W[Workstream service and user prompts]
```

With a direct adapter, Rigwell executes its tool loop and applies its per-tool gates. With a signed-in client, the client executes native coding tools under its own permissions; Rigwell records activity and coordinates the session. The temporary MCP bridge exposes selected coordination tools, not an unrestricted daemon administration interface. Policies requiring Rigwell-only per-tool enforcement can refuse a native backend.

### Workstream lifecycle

```mermaid
sequenceDiagram
    participant U as User
    participant L as Lead session
    participant W as Workstream service
    participant M as Persistent member
    L->>W: Propose goal and plan
    W->>U: Request approval
    U-->>W: Approve or edit plan
    L->>W: Spawn member with role and workspace
    W->>M: Start isolated session
    M->>W: Send progress or question
    W-->>L: Deliver message or event
    W-->>U: Surface required user input
    U->>W: Answer or change direction
    L->>W: Review, pause or archive
```

Approval creates the coordination scope; it does not make every later action universally authorized. Members remain attributable to their actor and session. A lead can coordinate messages and wait for events while user questions remain under user control. Pending service approval requests participate in the Session prompt registry and can be answered after view reattachment while that Session is alive. Native request history includes coordination receipts for the owning native backend.

### Storage and trust boundaries

```mermaid
flowchart TB
    subgraph Machine[Your selected machine]
        UI[User interfaces]
        D[Daemon and sessions]
        H[Profile data and local index]
        K[OS credential backend or private fallback]
        R[Repositories and worktrees]
        UI --> D
        D --> H
        D --> K
        D --> R
    end
    D -->|Explicit model context| P[Selected remote provider]
    D -->|Configured transport| M[SSH machine]
    D -->|Selected redacted data| Y[Configured sync destination]
    D -->|Approved tool access| C[MCP server or external integration]
```

Local coordination does not mean every workflow is offline. Model requests, configured integrations, sync and SSH can cross machine boundaries. Share/export redaction reduces known secret exposure but cannot recognize every piece of sensitive business data. Review the actual material and destination before sharing.

### Source map

| Area | Main implementation |
| --- | --- |
| Agent loop, prompts and Auto-Model Router | `src/agent/` (`router.ts`, `budget.ts`) |
| CLI, ACP, `doctor`, `mcp`, `loop` and exec modes | `src/cli/` (`main.ts`, `acp.ts`, `exec-modes.ts`, `doctor.ts`, `mcp.ts`, `loop.ts`) |
| Provider, code-host and native-client execution | `src/adapters/`, `src/auth/code-providers.ts` |
| Protocol and daemon | `src/protocol/`, `src/daemon/`, `src/sdk/` |
| Desktop (multi-window, split-pane, browser, 8-locale i18n) | `desktop/main/` (`window-manager.ts`, `localhost-ports.ts`), `desktop/preload/`, `desktop/renderer/` (`SplitView.tsx`, `BrowserTab.tsx`, `i18n.ts`) |
| Persistent coordination, Tasks & PR Auto-Fix | `src/workstreams/` (`tasks.ts`, `pr-autofix.ts`), `src/missions/` |
| Automations, Continuous Goals & Memory | `src/automations/` (`crons.ts`, `memory.ts`) |
| Git isolation, PR Layers & moved-code diff | `src/worktree/`, `src/review/` (`layers.ts`, `moved-code.ts`) |
| Execution, permissions and tools (`WebSearch`, `GenerateDroid`) | `src/tools/`, `src/permissions/`, `src/jobs/` |
| Settings, credentials, transcripts & Savings Analytics | `src/storage/`, `src/analytics/router-savings.ts` |
| Evaluations and reports | `src/eval/`, `eval/tasks/` |
| Remote, sharing and extensions | `src/machines/`, `src/sync/`, `src/mcp/`, `src/plugins/` |

## Troubleshooting and recovery

| Symptom | What to check | Safe next step |
| --- | --- | --- |
| First run has no models | The active profile and Settings > Custom Models | Configure one connection; do not paste a credential into the conversation |
| Lead reports the wrong model or effort | Model and Reasoning controls below the message box | Interrupt the turn if needed and check its effects. Select the intended profile and effort before sending another request. Use Settings > Session Defaults for future sessions. |
| Official client cannot be found | Its installation and optional absolute executable setting | Run that client's help/auth status locally; correct the path without changing provider or model |
| Authentication or rate limit error | The selected account, provider entitlement and reported error | Reauthenticate through the proper client or wait for the account limit; do not repeatedly retry an uncertain coding action |
| Local model will not load | Server URL, installed model, available RAM/VRAM and other model processes | Free appropriate resources or select a model that fits; preserve unrelated running work |
| A Workstream proposal disappeared after a view reload | Same saved session and daemon state | Reopen the same session in 0.4.2; a still-pending proposal is restored. Check for an existing Workstream before proposing again |
| A native command reports approval is required | Native client deny rules, displayed Rigwell permission panel and account state | Review the exact request and allow once or cancel; do not switch models or enable permission skipping to bypass a refusal |
| A permission prompt is waiting | Session, Inbox and Workstream member prompts | Approve only the intended operation, or cancel and clarify |
| Workstream member appears idle | Its transcript, queued messages, questions and budget | Inspect the reason before resuming or increasing a limit |
| Agent says a check passed but evidence is absent | Actual command output, exit code, files and CI | Request or run the specific missing check; do not treat the summary as a receipt |
| Update or download fails | Exact release asset, checksum, signature and available disk space | Retain the previous app and profile backup; report the precise error |
| App or daemon disconnects | Current process state, selected profile and saved session | Check for still-running work before restarting; resume saved work deliberately |
| Sync has conflicting revisions | Both copies and ownership/lease information | Inspect copies and backups before Restore; do not overwrite the only known-good version |

Use **Report a bug** to create a local diagnostic archive. It is not uploaded automatically. Review it before sharing, because redaction cannot guarantee removal of all sensitive data. Include operating system, app version, steps to reproduce, expected behavior, actual behavior and the relevant log or receipt. See [crash reports](crash-reports.md).

## Limits of this release

Rigwell **0.9.1** is the current release candidate across all three platforms (**0.9.0** is the latest published release): a signed Smart-App-Control-clean Windows NSIS `.exe`, a signed, Apple-notarized, stapled macOS arm64 `.pkg`, and Linux x64 `.AppImage` and `.deb` packages. See the [0.9.1 release notes](release-0.9.1.md) for current verification and upgrade details, and the [0.5.2 release notes](release-0.5.2.md) for earlier Model setup notes. Real connector registrations, Bitbucket/Azure DevOps credentials, remote SSH hosts, phone networks, email delivery, and Bedrock access depend on your own environment and credentials.

The current evaluation subsystem is smaller than Stax. Compatibility with real Stax exports has not been verified. A hosted Stax option and later open-source reuse assessment belong to the [next-version list](next-version.md), not this release.

## Glossary

| Term | Meaning |
| --- | --- |
| Session | A saved conversation and execution context in a working folder |
| Daemon | The local background service connecting interfaces and agent engines |
| Model profile | A configured way to access a model, including execution backend and options |
| Local profile | An isolated set of settings, sessions and credential namespaces |
| Worktree | A separate checkout tied to its own Git branch |
| Workstream | Persistent lead/member coordination around an approved goal |
| Mission | Planned, staged work with execution and validation |
| Convergence report | A written mapping from an approved spec to the change and the check that verified each part, saved beside the spec |
| Connector | A configured external tool/resource service, commonly through MCP |
| Autonomy | The level of action allowed without individual prompts; enforcement depends on the execution backend |
| Grader | A deterministic check or explicitly selected model judge used to evaluate a result |

## Reference library

For the current release: [0.9.1 release notes](release-0.9.1.md).

For installation and daily use: [Install](install.md), [Authentication](auth.md), [Desktop](desktop.md), [Review](review.md), [Clients](clients.md).

For connected work: [Machines](machines.md), [Phone](phone.md), [Sync](sync.md), [Sharing](sharing.md), [Connectors](connectors.md), [Desktop control](desktop-control.md), [Plugins](plugins.md).

For operations: [Workstreams](workstreams.md), [Automations](automations.md), [Triggers](automation-triggers.md), [Delegation](delegation.md), [Inbox](inbox.md), [Policy](policy.md), [Spend limits](spend-limits.md), [Profiles](local-profiles.md), [Release updates](release-updates.md).

For knowledge and quality: [Wiki](wiki.md), [Academy](academy.md), [Analytics](analytics.md), [Evaluations](evaluations.md), [Mission readiness](mission-readiness.md), [Local services](local-services.md), [Browser tools](browser.md), [Evaluation engine](eval.md), [Fallback models](fallback-models.md), [Workstream notifications](workstream-notifications.md), [Labs](labs.md), [Crash reports](crash-reports.md), [Hardware acceptance](hardware-acceptance.md), [Next-version scope](next-version.md) and [Specification clarifications](spec-clarifications.md).

The implementation contract is in [the specification](../spec/harness-spec.md). Maintainer evidence and outstanding acceptance are tracked in [the handoff](handoff/HANDOFF.md). The license is [AGPL-3.0-only](../LICENSE), with third-party notices in [NOTICE](../NOTICE).
