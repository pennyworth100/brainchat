# Dimle release rules

- Every shipped change must increment root package.json version and synchronize package-lock.json (use npm version patch --no-git-tag-version). Do not use commit subjects alone as release numbering.
- The application header and /api/version use src/lib/app-version.ts, sourced from package.json. Never hardcode a separate UI version. Verify both on staging after deployment.
- Publish the exact tested commit, run CI, deploy staging first. Every change must be handed to Elon for independent testing of the deployed candidate; assistant tests and CI do not replace his acceptance. Max may also test. Record Elon's actual results and gaps; do not claim acceptance while pending. Production requires Max's acceptance of that candidate. Preserve a rollback deployment.
- Report application and separately deployed adapter versions separately.
- Max removed the automatic test bot from staging river372 on 2026-12-22. Do not recreate/restart ai.alfred.dimle-a2a-staging or substitute a room bot for the main assistant without a new explicit request. Main-session personal test participation uses the browser, with project context, not private memories or administrative permissions exposed to room participants. Production storm935 remains untouched.
