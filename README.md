# Todo

A single-page to-do app (daily goals, follow-ups, importance/urgency matrix) that runs from GitHub Pages and works as an installable phone app.

The code in this repo is public. Your list is not: it lives as `todo.json` in a separate **private** repo, and each device is given a fine-grained token that can reach only that repo.

## First run on a device
1. Open the Pages URL. The app asks for your GitHub username, the data repo name and a token.
2. The token needs **Contents: Read and write** on the data repo only. It is stored in that browser's localStorage and never sent anywhere except `api.github.com`.
3. On a phone, use *Add to Home Screen* (iOS Safari) or *Install app* (Chrome) to get an app icon.

## Search
The bar under the tabs searches the whole list: titles, the step and project a task belongs to, type, notes, checklists, links and who you're waiting on. That includes tasks the Matrix doesn't show (steps with open sub-steps, anything waiting, anything finished). Type words in any order, or parts of words. Results can be ticked, edited or opened in the Matrix or Calendar. Press `/` to jump to it and Escape to clear it.

## Settings
The **Settings** tab holds:
- **Appearance** (this device only): light, dark or match the device; accent colour; which tab to open on.
- **Task types** (saved with the list): names, colours, which types start as Low importance, and the default type. Renaming a type renames it on its tasks; removing one moves its tasks to the default type (History can undo it).
- **Importance guide** (saved with the list): what High, Normal and Low mean. It is shown on the Matrix and sent to Claude in Export.

These are stored in a `settings` block inside `todo.json`. A list with no `settings` block uses the built-in defaults, so older lists keep working unchanged.

## Giving someone else their own list
One copy of the app serves everyone. Each person has their own private data repo, their own token, and their own settings, so nothing is shared between lists. Send them `GETTING-STARTED.md`, which walks through creating the GitHub account, the `todo-data` repo (seeded from `starter-todo.json`) and the token.

## How syncing works
- Every save is a commit to `todo.json` in the data repo, so the repo history is also your backup.
- Edits made offline are kept on the device and saved when the connection returns.
- If two devices save at once, the later one pulls the newer file and re-applies its edit on top.

## Files
- `index.html` the app
- `store-web.js` browser version of the store: the same rules as the original `store.js`, plus GitHub sync
- `schedule.js`, `projects.js`, `matrix.js` shared logic (unchanged)
- `exchange.js` Export for Claude / Import with preview
- `search.js` what the search bar finds and in what order
- `sw.js`, `manifest.webmanifest`, `icons/` make it installable and available offline
- `GETTING-STARTED.md`, `starter-todo.json` setup guide and starting list for a new person

Opened from `http://localhost` with the original `node server.js` running, the page uses that server instead of GitHub.
