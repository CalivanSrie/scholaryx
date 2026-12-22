# Demo site on a Linux server

These files put the Scholaryx demo on one Linux server (Ubuntu with systemd) behind a tunnel: the site listens on
`127.0.0.1` only, keeps its data in `/srv/scholaryx/data`, uses the json database, and puts the demo data back to
its starting copy every night at 03:00 and every time the service starts (also after a reboot).

| File | What it is |
|---|---|
| `make-bundle.js` | Builds an install bundle from one commit, on any computer with git and Node (Windows too). |
| `install.sh` | Installs or updates the demo from a bundle on the server. Run it again for every new bundle. |
| `scholaryx.service` | The systemd service: user `scholaryx`, `127.0.0.1` only, restarts by itself, may write only to `/srv/scholaryx/data`, and may reach only addresses of this computer (`IPAddressDeny=any`, `IPAddressAllow=localhost`). |
| `secrets.env.example` | The settings of the service. Copied to `/etc/scholaryx/secrets.env` on the first install only. No passwords or keys: the site makes its own keys on the first start and keeps them in its private folder. |

## 1. Make a bundle (on your computer)

```
node web/deploy/demo/make-bundle.js --commit <commit> --out <folder>
```

`--commit` is any commit (default `HEAD`). The bundle is the folder `<folder>/scholaryx-<first 12 characters>/`:

- `scholaryx-<commit>.tar.gz`: `git archive` of `web/` at that commit. Only files in git are in it, and the script
  stops without writing anything if the archive holds the private folder, `_scratch`, `reports`, real data from
  `web/data` (the database, `db/`, `files/`, uploads, pages; only the `.gitkeep` of an empty `db/` or `files/`
  folder passes), a `.sqlite*` or `.db` file, `.env`, `secrets.env` with any ending but `secrets.env.example`,
  `site.conf` or key files.
- `COMMIT`: the full commit id.
- `install.sh`, `scholaryx.service`, `secrets.env.example`: taken from the same commit (from this folder when the
  commit is older than these files).
- `SHA256SUMS`: the sha256 of every file above.

Changes that are not committed are not in the bundle.

## 2. Install or update (on the server, as root)

Needs Node 24 or newer (26 recommended), npm, curl and systemd. Copy the bundle folder to the server, then:

```
sudo bash install.sh
```

When the server's own Node is older and other services share it, give the site its own Node instead of
upgrading the whole server: unpack the official Linux build from nodejs.org (checked against its
`SHASUMS256.txt`) in `/opt`, add a systemd drop-in for the site's service with
`Environment=PATH=/opt/<node folder>/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, and run
the script with that Node first in the path: `sudo env PATH=/opt/<node folder>/bin:$PATH bash install.sh`. The
drop-in sits next to the service file, so later installs keep it.

The same script does the first install and every update:

1. checks every file against `SHA256SUMS` and stops on any difference;
2. stops if `/srv/scholaryx`, `/etc/scholaryx`, `releases`, `data` or `secrets.env` is a symbolic link, or if
   `current` is anything but a link to `releases/<commit>`. Run as root, it also stops unless `/srv/scholaryx` and
   `/etc/scholaryx` belong to root and cannot be written by their group or by others (for example `0750
   root:<site user>` or `0755 root:root`). Folders that exist keep their mode and owner; missing ones are made
   `0755 root:root`;
3. makes the system user `scholaryx` (no login) when it does not exist, and stops if that user has uid 0;
4. makes `/srv/scholaryx/data` (owned by `scholaryx`, mode 700) without following a link;
5. makes `/etc/scholaryx/secrets.env` from `secrets.env.example` when it does not exist (written as a `0600`
   temporary file in the same folder, then moved into place), and never writes over it later. It must keep
   `SCX_SITE_MODE_LOCK=demo`, `HOST=127.0.0.1` and a `PORT`. The file is read the way systemd reads it: spaces
   before a name and around `=` are dropped, a value in one matching pair of `"` or `'` loses the pair, lines
   starting with `#` or `;` are skipped. The script stops on a line that ends with `\`, a quote that is not closed
   on its line, or `SCX_SITE_MODE_LOCK`, `HOST` or `PORT` given twice with different values;
6. unpacks the bundle in `/srv/scholaryx/releases/<commit>/` and runs `npm ci --omit=dev` there (a release already
   unpacked is used as it is);
7. writes `scholaryx.service` to a temporary file in the systemd folder and moves it into place; when the file
   there differs, the old one is kept aside until the end. Then it reloads systemd and enables the service;
8. points the link `/srv/scholaryx/current` at the new release in one step and restarts the service;
9. waits until `http://127.0.0.1:<PORT>/api/health/live` answers (300 seconds at most: the very first start makes
   the demo data, which takes a while);
10. keeps the 3 newest releases, plus the one in use and the one before, and removes older ones.

If the site does not answer, the script puts the old `scholaryx.service` back and reloads systemd, points
`current` back at the release that ran before, restarts the service, checks it again and ends with an error. The
new release stays unpacked so it can be looked at. When no release ran before (a first install), the link `current` is
removed and the service is stopped and does not start at boot, until `install.sh` is run again.
Temporary and kept-aside service files are removed when the script ends.

The service may connect only to addresses of this computer: the demo sends no mail (no `SCX_SMTP_URL`), and sign-in
with an outside provider, the translator, directory sync, admissions, the CAPTCHA check and webhooks are off or
locked on a demo site. Turning any of these on for a site needs the two `IPAddress` lines removed.

Every restart puts the demo data back to its starting copy (`SCX_DEMO_RESET_ON_START=1`): visitors' requests,
uploads and sign-ins are gone after an update or a reboot.

## 3. Go back by hand

```
ls -lt /srv/scholaryx/releases
sudo ln -sfn releases/<commit> /srv/scholaryx/current.new
sudo mv -Tf /srv/scholaryx/current.new /srv/scholaryx/current
sudo systemctl reset-failed scholaryx
sudo systemctl restart scholaryx
curl -fsS http://127.0.0.1:3100/api/health/live
```

`reset-failed` clears the count of failed starts: after 10 of them in 10 minutes systemd refuses a restart.

Or run `install.sh` from the older bundle again.

## Settings

| Name | Value | Why |
|---|---|---|
| `SCX_SITE_MODE_LOCK` | `demo` | The site shows the demo data set only; it cannot be switched from the web. |
| `SCX_TRUST_PROXY` | `cloudflare` | The visitor's address comes from Cloudflare (the site is reached through a Cloudflare Tunnel). Behind any other proxy do not keep this value: set it as [SECURITY.md](../../../SECURITY.md) section 4 says. |
| `SCX_DEMO_RESET_ON_START` | `1` | Every start of the service puts the demo data back to its starting copy before the site opens. Any other value, or none, keeps the data across restarts. Has no effect on real data. |
| `HOST`, `PORT` | `127.0.0.1`, `3100` | Only this computer (and so the tunnel) reaches the site. |
| `SCX_DB_ADAPTER` | `json` | No database server is needed. |
| `SCX_JSON_FILE`, `SCX_PRIVATE_DIR`, `SCX_UPLOAD_DIR`, `SCX_SITE_DIR`, `SCX_FORMS_DIR`, `SCX_BACKUP_DIR` | under `/srv/scholaryx/data` | All data lives outside the release, so an update or a rollback never touches it. |

Optional: `SCX_PUBLIC_URL=https://<the demo address>` makes sign-in cookies https-only.

## Trying `install.sh` elsewhere

Every root path can be moved for a test: `SCX_SRV` (default `/srv/scholaryx`), `SCX_ETC` (`/etc/scholaryx`),
`SCX_UNIT_DIR` (`/etc/systemd/system`), `SCX_USER` and `SCX_SERVICE` (`scholaryx`), `SCX_KEEP` (`3`),
`SCX_HEALTH_SECONDS` (`300`). `SCX_ALLOW_NON_ROOT=1` lets it run without root, with stand-in `systemctl`,
`useradd`, `chown` and `id` commands first in `PATH`; the root-owner check of step 2 runs only as root.

A server that holds several sites may keep `/etc/<site>/site.conf` (in the folder named by `SCX_ETC`) with a line
`PORT=<number>`: the first install uses that port when `SCX_PORT` is not given. The file is optional, is read the
same way as `secrets.env`, and may not be a symbolic link.

`--print-config` prints the service and settings files and installs nothing; any other option is refused. The values
are checked before anything is done, and `--print-config` checks them too:

- `SCX_SRV`, `SCX_ETC`, `SCX_UNIT_DIR`: absolute, letters, digits, `. _ - /` only, no `.` or `..` part, no `//`,
  no `/` at the end. `SCX_SRV` and `SCX_ETC` may not be `/` or a system folder (`/etc`, `/srv`, `/var`, `/usr`
  and below, `/etc/systemd` and below, …).
- `SCX_USER`: a system user name, not `root`.
- `SCX_SERVICE`: starts with a letter or digit, then letters, digits, `. _ -`.
- `SCX_PORT` (or `PORT` in `site.conf`) 1024–65535, `SCX_KEEP` at least 2, `SCX_HEALTH_SECONDS` at least 1: plain
  numbers without a leading `0`.
