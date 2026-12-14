# Releasing Bastion

Releases live in this repo's **Releases**: the installer, the update file Bastion checks (`latest.json`) and the download page (GitHub Pages). Pushing a version tag does it all (`.github/workflows/release.yml`).

## One time

1. **The update key** (done once, on your PC; keep the private half to yourself):
   ```
   cargo tauri signer generate -w "%USERPROFILE%\.tauri\bastion.key"
   ```
   The public half goes in `src-tauri/updater-pubkey.txt` (already there). Back up `bastion.key` **and its password** together: without both, installed copies can't take updates from you.
2. **Two secrets** (Settings › Secrets and variables › Actions › New repository secret):
   - `TAURI_SIGNING_PRIVATE_KEY`: the whole contents of `bastion.key` (`notepad "%USERPROFILE%\.tauri\bastion.key"`)
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password

   Publishing uses the workflow's own GitHub token, so no other token is needed.

## Each release

1. Set the version in `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` (the same number, e.g. `0.3.9`), and add its lines to `core/data/whats_new.json` (they become the release notes and the in-app What's new).
2. Commit and push to main, then tag and push the tag:
   ```
   git tag v0.3.9
   git push origin v0.3.9
   ```
   A beta is a tag with a dash, e.g. `v0.3.9-beta.1`: only people on the Beta setting get it.
3. Watch it in the **Actions** tab (about 10–25 minutes). It stops early if the tag doesn't match the version or the public key is missing.

## After the first stable release

- Settings › Pages › Source: **Deploy from a branch**, branch **gh-pages**, folder **/ (root)**. The download page is then at `https://gameplaypatriot.github.io/Bastion-Companion-App/`.
- Check it end to end: download from the page, run Setup (SmartScreen › More info › Run anyway), and in Bastion open Settings › Updates: it should say it's up to date.
