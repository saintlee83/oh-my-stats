# Report and sharing verification

Checked December 17, 2026 on macOS arm64. Tests used temporary home directories, synthetic usage and accounts, local SQLite and the built Worker with local D1. No production data or settings changed.

## Release notes

Apply [0006_machine_sync.sql](../migrations/0006_machine_sync.sql) before deploying the Worker. It adds a per-machine success time and a short failure category. Existing connections show an unknown sync time until the next accepted upload. Earlier sign-ins cannot establish a successful sync time.

Release the matching agent for the explicit GitHub opt-in, multi-batch completion marker and annual GitHub details. On a new connection, the first successful `oms sync --github` enables subsequent repository collection on that computer. Machines already signed in with older settings retain their schedule. Older GitHub snapshots still render. A new collection supplies weekly contributions, yearly language totals, commit hours and yearly streaks. Coding hours mean the distribution of commit times by hour of day. They cannot establish hours worked.

## Repository checks

Started from a fresh local clone of `dc65f69` with the repair changes applied, without local credentials, existing build outputs or an existing database.

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passed with pnpm 10.28.1 and Node 25.3.0. No lockfile change. |
| `pnpm typecheck` | Both TypeScript projects passed. |
| `pnpm test` | 256 passed, none failed or skipped. |
| `pnpm build` | Passed. Vite emitted source map warnings for the React Server Components plugin. |
| `pnpm db:local` | Passed with all six migrations on a new local database and with migration 0006 on the previous schema. |
| `cd agent && cargo test --locked` | 111 passed, including 98 unit tests, 8 native usage tests and 5 update tests. |
| `cd agent && cargo build --locked --release` | Passed for macOS arm64. |
| `git diff --check` | Passed. |

## Walkthroughs

| Area | Verified locally |
| --- | --- |
| First use | The homepage suggested Windows PowerShell for a Windows browser and macOS and Linux otherwise. Switching worked manually. Commands remained selectable when copying failed. The empty dashboard and README used the same sequence. |
| CLI | Tested the shell installer and PowerShell 7.4 on macOS against local archives with checksums. Used the development sign-in path with a stand-in GitHub CLI. Empty and populated previews matched the usage requests. Two test machines reported 175 tokens each, for 350 total on a private account. An unavailable repository login produced a separate GitHub retry message. A test build with the GitHub API pointed at a local fixture completed optional GitHub sync. A stand-in intercepted service registration. |
| Browser | Chromium at 390 and 1440 CSS pixels in light and dark appearances. Firefox and WebKit at 390 pixels. Both hero actions and the report preview fit above setup. Checked tab links, arrow keys, browser history, date entry, copy success and denial, theme selection and image downloads. Selected mobile pages passed automated axe checks after table focus and color corrections. With scripts disabled, verified manual OS selection, range links and selectable Markdown. |
| Session states | New account, connected machine, empty upload, rejected upload with retry, successful sync, AI-only, GitHub-only and combined reports. Tested signed-out, owner, group member and unrelated sessions. Private previews omitted group names and device details. |
| Sharing | The built Worker returned 404, 200, then 404 for a private, published and unpublished profile and its public image and text routes. Ranking eligibility changed with publication. Members retained access to the group board. The second-location cache simulation returned one second of remaining lifetime after 299 seconds and no profile at 300 seconds. |
| Metrics | Fixed inputs covered 25.6B total tokens, 19.9B named, 13.5B for one model (52.7% of the total) and 5.7B unknown. Additional cases covered undated usage, duplicate account-wide totals, cache-heavy data, absent prices, unknown model IDs, leap days, tied positions, zero baselines and incomplete history. |
| Cards and Wrapped | Rendered linked Markdown locally using GitHub's cmark-gfm parser and opened the result in a browser. Checked the destination, alternative text and component order. The five themes passed light and dark contrast checks. Year selection and SVG and PNG downloads worked. Removed the token total, favorite model and languages and checked the exported image and SVG description for excluded data. |

Useful regression coverage lives in [repair.test.ts](../test/repair.test.ts), [groups.test.ts](../test/groups.test.ts), [profile-page.test.ts](../test/profile-page.test.ts), [embeds.test.ts](../test/embeds.test.ts) and the agent tests.

## Remaining release checks

- Run the native Windows builds and installer on Windows PowerShell 5.1 and PowerShell 7, including PATH persistence and startup registration. PowerShell on macOS used a macOS binary in a fixture ZIP.
- Verify actual service startup and scheduled uploads, live GitHub OAuth and repository access, and the hosted README image proxy if releasing. Local testing used no real accounts, registered services or public README changes.
- Check the deployed cache from multiple locations if needed. The local test verifies the five-minute application limit. External copies and search indexes follow their own retention rules.
