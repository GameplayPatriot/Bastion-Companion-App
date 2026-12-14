# Releasing Bastion

The source stays in the private repo (`GameplayPatriot/Bastion-Companion-App`). Installers, the update file and the download page go to the public repo `GameplayPatriot/Bastion`. Pushing a version tag to the private repo does the rest (`.github/workflows/release.yml`).

## One time, before the first release

1. **Make the public repo.** On GitHub: New repository › name `Bastion` › **Public** › create. Add `public-repo/README.md` from this folder as its README.
2. **Make the update key** (on your PC, keep the private half to yourself):
   ```
   cargo tauri signer generate -w "%USERPROFILE%\.tauri\bastion.key"
   ```
   It asks for a password (you can leave it empty) and prints the **public** key. Paste that public key into `src-tauri/updater-pubkey.txt`. Back up `bastion.key`: without it, installed copies can't take updates from you.
3. **Add three secrets** to the private repo (Settings › Secrets and variables › Actions › New repository secret):
   - `TAURI_SIGNING_PRIVATE_KEY`: the whole contents of `bastion.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password (leave the value empty if none)
   - `RELEASES_TOKEN`: a fine-grained token (GitHub › Settings › Developer settings › Fine-grained tokens) with access to **only** `GameplayPatriot/Bastion` and **Contents: Read and write**.
4. **Push the current source** to the private repo (main branch).

## Each release

1. Version in `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` (the same number, e.g. `0.3.7`), and its lines in `core/data/whats_new.json` (they become the release notes).
2. Commit, push, then tag and push the tag:
   ```
   git tag v0.3.7
   git push origin v0.3.7
   ```
   A beta is a tag with a dash, e.g. `v0.3.8-beta.1`: only people on the Beta setting get it.
3. Watch it in the private repo's **Actions** tab (about 15–25 minutes). It stops early if the tag doesn't match the version or the public key is missing.

## After the first stable release

- Public repo › Settings › Pages › Source: **Deploy from a branch**, branch **gh-pages**, folder **/ (root)**. The download page is then at `https://gameplaypatriot.github.io/Bastion/`.
- Check it end to end: download from the page, run Setup (SmartScreen › More info › Run anyway), and in Bastion open Settings › Updates: it should say it's up to date.
