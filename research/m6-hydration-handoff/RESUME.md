# M6 Hydration — local handoff (2026-11-30)

Transfer-only research branch. Do not merge into main or deploy. The package contains synthetic M6 data and private coordinator material; keep in this private repository and outside all Judge contexts.

## Expected archive

Place the byte-identical archive at `research/m6-hydration-handoff/M6_HYDRATION_LOCAL_HANDOFF.zip`.

- SHA-256: `5d982b3c79f56848dbe92d80b415311b28b6455ddbcdff6f0cf51bc3d5660b33`
- Size: 2,537,194 bytes.
- 139 entries; 138 manifest checks matched in ChatGPT inspection. Standard credential-pattern scan of nested ZIPs found no matches; this is not a guarantee of absence of sensitive data. Never add local authentication files.
- Status at creation of this document: archive upload PENDING. The Cloud workspace that built the ZIP must push the original binary; this document is not a substitute for it.

## Resume on PC

Use an isolated worktree/clone or download the ZIP from this private branch using your existing GitHub credentials. Verify the archive SHA-256 before extraction. Extract outside your production working tree. Read the package's AGENTS.md and README.md. The package includes all 52 official inputs, the confirmed 12-slot Pilot plan, the original 45 responses, the frozen validator and dependencies, the runner, and the verification/401 logs.

The authoritative validator commit is `8fa68137b4e045ca06e85a967fa27df6f25705b8`. Historical dual replay was 45/45; official Pilot hash checks were 12/12. No new Judge responses exist. The first attempt failed at authentication (401); 11 slots were unattempted. Keep that attempt immutable.

1. Verify the package manifest and frozen validator via the documented offline commands.
2. Use a valid local Codex ChatGPT login; do not copy credentials into the repository, logs or output archive. Verify local Docker and matching native Linux Codex binary as specified in README.md. Use gpt-5.4 / medium if available; if not, report the limitation and fix a single supported model/effort before the first successful Pilot call.
3. Execute the 12 official Pilot slots in separate processes and isolated containers with only each slot's packet and fixed P-noexample. Keep Coordinator data and other responses out of Judge context. No synthetic or reused responses.
4. Preserve every raw response and metadata; run the frozen dual validator and report paired Before/After results and independent semantic review separately. If authentication fails again, stop rather than generating a false result. Keep outputs local.
5. Return a results ZIP to the researcher; do not push raw responses, credentials, or new logs automatically. No Extension calls, Bedrock/API charges, PR, merge, or deployment in this scope.

The Hydration sidecar is deterministic navigation, not a gold answer. A 12-slot pilot cannot establish statistical significance or general model superiority.

## Upload procedure for original Cloud workspace

Find the already-built original archive. Check its SHA-256 against the value above. Use a separate checkout/worktree of this branch, copy only the exact ZIP to the specified path, commit and push fast-forward to this branch. Verify the remote blob bytes and archive SHA-256 after push. Do not regenerate the package or modify production files. Report the remote commit and path.
