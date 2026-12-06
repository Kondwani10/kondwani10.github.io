# Pickleball Zero

Social mixed-doubles and round-robin organizer: fair sit-outs, rotating partners, fixed teams, standings, bonus rounds, medal matches and a podium. No accounts.

## Two versions

- **One-device** (this site’s home page): everything stays in this browser. Open [offline.html](offline.html) to save a single-file copy and use it without a network.
- **Multi-phone**: [pickleball-zero.github.io/live/](https://pickleball-zero.github.io/live/) — players open a link (or scan a QR code) to see their next game and enter scores. The organizer link stays private.

Create a session on the multi-phone page, bookmark the organizer URL (`#/s/<id>/admin?key=…`), and share the player URL (`#/s/<id>`).

## Formats

Pick a format on the board before round 1 (or in Settings). You can switch mid-session; only rounds that haven't started change.

- **Rotate** (default): fair sit-outs, mixed partners, fewest repeat partners and opponents.
- **Up & down ladder**: winners move up one court, losers move down one, and partners split each round. Top-court winners and bottom-court losers stay. Fixed teams move as a unit. Set the top court under Courts → Court order. Round 1 is a random draw.

- **Match by record**: after each round, players or fixed teams with similar records (per Rank by) share a court, best records on the top court. Nobody is eliminated; repeat partners and opponents are avoided. Round 1 is a random draw.

**Rank by** (Settings → Ranking, or on the board before round 1): wins (win %, default), total points scored, or point differential. Each falls back through the other measures. The label under the standings names the choice, and bonus rounds, medal seeding and the ladder's first round follow it. Tip: points are fairest when every game is the same length.

**Match length** (board before round 1, or Settings): single game, best of 3 or best of 5. Medal/finale games can have their own length, and each court's match can be changed before it is scored. A series is entered one game at a time (the +11/+6 chips work per game). Standings count match wins; every game's score feeds points scored and point differential. Next round and End session wait for undecided series. Changing the length applies to rounds that haven't started. CSV export adds `bestof` and `games` columns; older files still import. /live/ needs migration `005_best_of_series.sql`.

The multi-phone home page keeps a private list of sessions opened on that device. A missing session is marked “no longer available.” You can remove any entry from the list (it is not deleted for anyone else).

## Releasing

Run `node tools/bump-version.js` before every push. It stamps a new build version into `version.json`, the pages and every script/style link, syncs the shared files into `live/`, and rebuilds `offline.html`. Open pages check `version.json` and show a tap-to-refresh bar when a newer build exists; it never reloads by itself. To show a short maintenance notice, run `node tools/bump-version.js --message "text"` (and `--clear-message` to remove it); you can also edit `version.json` directly and push, no code change needed.

## License and terms

This project is released under the [MIT License](LICENSE). Copyright 2026 Pickleball Zero. By using the app you agree to the [Terms of Use](terms.html).
