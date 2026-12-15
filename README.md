# Entity portal

A read-only page where each player sees their own entity: Funds, income per asset, modifiers, costs, loans, operators, capabilities and a record of every session. Everything comes from the GM's Google Sheet. Nobody edits anything here.

## How it stays private

- Each entity's data is published as one encrypted file in `data/`. The repository is public, but the files are unreadable without that entity's password.
- Players choose their own password on the setup page. The page turns it into a **registration code**: a public key, plus a private key locked with the password (Argon2id, 64 MiB). The password never leaves the player's browser, so the GM never sees it.
- Publishing locks each entity's file to that entity's public key (P-256 ECDH, HKDF-SHA-256, AES-256-GCM). Only the matching private key opens it, and only the player's password unlocks that key.
- The pages load no outside code, show every value as plain text, and file names are random IDs.
- The one real risk is a weak password, because anyone can download the files and guess offline. The setup page refuses short or easy passwords.

## One-time setup (GM)

1. **Create the repository.** On GitHub: New repository, any name (for example `portal`), **Public**, no template.
2. **Upload the files.** In the new repository: Add file > Upload files. Drag in everything from this folder (`index.html`, `setup.html`, `assets`, `vendor`, `data`, `tools`, `README.md`, `.gitignore`, `.nojekyll`). Commit.
3. **Turn on Pages.** Settings > Pages > Build and deployment > Source: *Deploy from a branch*, Branch: `main`, folder `/ (root)`. Save. After a minute or two GitHub shows the address, such as `https://yourname.github.io/portal/`.
4. **Put the address in the sheet.** Settings tab, cell B64 (*Portal site address*). The Entities tab then shows each entity's *Personal link* (column AE), and Settings B65 shows the *Player setup page*.
5. **Register the players.** Send every player the setup page link. Each one sends back a registration code in their channel. Paste it into that entity's *Registration code* cell (Entities, column AD).
6. **Publish** (next section), then send each player their personal link from column AE.

## Each session

1. Resolve the session in the sheet as usual: dice rolls, and any income lost to an Exposure shock, on the Session tab.
2. For each entity, fill in one row on the **History** tab: Session, Entity, Years, the money figures from the Session tab, IP, Exposure, a one-line Action, the Result and an optional Note. For actions, also copy the calculator's scores (Domain, factors, Tag, Market, Q, Plausibility, GM adjustment and reason, E_eff, roll, cost, income added); the Balance tab reads them.
3. Close the session (the note at the top of the Session tab lists it): copy Funds after session into Entities, add this session's years to *Years passed before this session*, add the installments paid on the Loans tab, and raise the session number.
4. Publish.

Claude can do steps 2 and 3 for you, see below.

### Publishing with Claude

Tell Claude "publish session N" with the one-line action and result for each entity. Claude exports the sheet, records the session in History, updates Funds, loans and the session number, builds the encrypted files and either pushes them to the repository or sends a zip of the `data` folder to upload.

### Publishing yourself

1. In Google Sheets: File > Download > Microsoft Excel (.xlsx).
2. Once: install Python 3, then `pip install -r tools/requirements.txt`.
3. Run `python tools/build.py path/to/Boom.xlsx` from this folder. It writes `data/*.json` and prints only names, key fingerprints and file sizes, never data.
4. Upload the `data` folder to the repository (or `git add data && git commit && git push`). Delete the .xlsx afterwards; it is readable.

## Common tasks

| Task | What to do |
|---|---|
| Player forgot their password | They make a new code on the setup page; replace the old code and publish. History is rebuilt from the sheet, so nothing is lost. |
| New entity | Add its row on Entities, then give it a Portal ID: `python tools/build.py --new-id` (or ask Claude). |
| Check a code arrived intact | Open `check.html` on the portal site and paste the code (or run `python tools/build.py --check-code "RPK1...."`). Compare the fingerprint with the one the player saw on the setup page. |
| Hide the cause of a modifier | Modifiers tab, *Shown to player* = *Effect only*. The player sees "Unexplained change" with the real percentage. |
| Remove an entity's page | Clear its Portal ID and publish; its file is deleted. |
| New contract | The calculator's Checks line gives its end year; type it in Assets, *Contract ends (year)*. It stops paying by itself. |
| Staged build | Add the remaining stages on the Loans tab with Terms *Staged build*: one stage per in-game year, no interest. |
| New investment | Record *Market when built*, *Plan quality when built*, Value, PT and *Starts earning (year)* on the Assets tab, as the calculator's Checks line says. Market 3–4 then fades by itself; type a rival in *Rivals since built*. |
| Older sheets | The build reads both the old turn labels and the new session labels. |

## What players see

Shown exactly: Funds, IP, income per pool and per asset (base, modifier, income now, sale value), facilities, active modifiers with their sessions, costs, loans, borrowing limit, laundering limit (Illicit entities only), operators (role, specialty, grade, condition), capabilities, domains, and every recorded session with a chart, including any GM adjustment and its reason.

Shown as a word: Exposure (Quiet, Noticed, Watched, Under investigation, Hunted) and operator loyalty (Disloyal, Wavering, Steady, Loyal, Devoted).

Never shown: any Notes column, the Player column, Value and PT of assets, Market scores, modifier causes marked *Effect only*, the Balance tab, and anything about other entities.

## Files

| Path | What it is |
|---|---|
| `index.html`, `assets/viewer.js` | The page players open with their personal link |
| `setup.html`, `assets/setup.js` | The one-time password setup page |
| `check.html`, `assets/check.js` | The GM's page for checking a registration code's fingerprint |
| `assets/crypto.js` | The encryption code both pages share |
| `assets/style.css` | Layout, light and dark |
| `vendor/` | Argon2id and the password-strength checker, copied in with their licenses |
| `data/` | One encrypted file per registered entity |
| `tools/build.py` | Builds `data/` from the sheet |
