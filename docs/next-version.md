# Next-version list

This is the tracked list of owner-requested work for future versions, including Windows maintenance patches. Version 0.9.1 is being prepared on top of 0.9.0. These items do not change current release scope or acceptance. Record future requests here rather than adding them to the current release checklist.

## NV-001: Optional hosted Stax workflow (dropped)

- Requested by the owner on 2026-11-15; **dropped by the owner on 2027-01-01**.
- No investigation, workflow selection or implementation is scheduled. Revisit only if the owner explicitly requests it.

## NV-002: Later open-source Stax integration assessment (dropped)

- Requested by the owner on 2026-11-15; **dropped by the owner on 2027-01-01**.
- No assessment or integration is scheduled. Revisit only if the owner explicitly requests it.

## NV-003: DevHarmonics integration proposal withdrawn

- Cancelled by the owner on 2026-11-15. The plan was discarded before implementation.
- No integration, reduced verification feature or follow-up investigation is scheduled. Revisit only if the owner explicitly requests it.

## NV-004: Workstream member write boundaries

- Requested by the owner on 2026-11-18. Included in the Windows 0.4.4 candidate for local direct-model members with approved structured assignments.
- Observed in the headless live Dispatch Lab run on installed Windows 0.4.3. Verifier's assigned project file was `test/acceptance.test.js`. Before integration approval, Verifier created a temporary harness outside its assigned files that referred to code from multiple worktrees. Its own Git worktree still showed only the assigned file, so checking the worktree diff alone missed the external writes.
- The daemon denies and records writes outside assigned files. Members can review peer worktrees and ask the lead to perform operations beyond their assignment. The scoped path uses direct file tools; signed-in native clients can coordinate as lead.
- The daemon regression verified denied writes and their records. The headless live Dispatch Lab completed review and approved integration with all three members staying within their assigned files. Evidence is recorded in the [Rigwell handoff](handoff/HANDOFF.md#state).
