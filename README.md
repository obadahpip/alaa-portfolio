# Alaa Almufatesh portfolio

A static portfolio site with an admin panel, made for GitHub Pages. There is no build step and no server.

| Path | What it is |
| --- | --- |
| `index.html`, `assets/` | The public site, in English and Arabic |
| `admin/` | The admin panel, at `/admin/` on the live site |
| `content/content.json` | All text, contact details and the video list |
| `media/` | Videos, covers and timeline stills |
| `tests/` | Unit and browser tests |

## Hosting

In the repository on GitHub, open Settings, then Pages. Choose "Deploy from a branch", then `main` and `/ (root)`.
The admin panel saves to the repository's default branch, so Pages must publish that same branch.

## Signing in to the admin panel

The panel saves straight to this repository through GitHub's API, so it needs an access key:

1. Open <https://github.com/settings/personal-access-tokens/new> with the account that owns the repository.
2. Under Repository access, choose "Only select repositories" and pick this one.
3. Under Permissions, add "Contents" with "Read and write".
4. Generate the token and paste it into the panel.

Whoever has the key can change this repository, so share it privately. Delete it on GitHub to cut off access.
The key is kept for the browser tab only, unless "Stay signed in on this device" is ticked. Pages on the same
`github.io` account share browser storage, so tick it only if every site on that account is trusted.

## Limits

- Uploads are limited to 35 MB each, as MP4 with the H.264 codec. Longer videos go on YouTube or Vimeo, added by link.
- GitHub Pages allows sites up to 1 GB, with a soft limit of 100 GB of traffic a month.
- Deleted videos leave the site but stay in the repository's history.

## Running it locally

    npm start                      # http://127.0.0.1:8080
    npm test                       # unit tests
    npm install && npm run test:browser   # needs Google Chrome

## Fonts

Kufam and IBM Plex Sans Arabic, both under the SIL Open Font License. The licences are in `assets/fonts/`.
