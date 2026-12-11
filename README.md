# Survivor Fantasy League

A website for running a fantasy league on the current season of *Survivor*. It's plain HTML, CSS and JavaScript with no build step.

- **Live data**: scores come from the [survivoR](https://github.com/doehm/survivoR) dataset API, and cast photos from the Survivor Wiki API.
- **Commissioner accounts**: the commissioner signs in, sets up the league, and shares one link. Everyone else opens the link to see standings, odds and analytics, with no account needed.

---

## Put it online (about 10 minutes, all free)

### 1. Create the database (Supabase)

1. Go to <https://supabase.com>, sign up, and click **New project**. Any name and region will do. Save the database password somewhere.
2. When the project is ready, open **SQL Editor → New query**. Paste the whole of [`supabase/schema.sql`](supabase/schema.sql) and click **Run**.
3. Open **Project Settings → API**. Copy the **Project URL** and the **anon public** key into [`config.js`](config.js):

   ```js
   window.SF_CONFIG = {
     supabaseUrl: 'https://abcdefgh.supabase.co',
     supabaseAnonKey: 'eyJhbGciOi...',
   };
   ```

   The anon key is meant to be public. The database rules in `schema.sql` are what stop anyone except a league's commissioner from changing it.

### 2. Publish the site (GitHub Pages)

1. In **GitHub Desktop**, choose **File → Add local repository…** and pick this folder. Then click **Publish repository**, and untick "Keep this code private" if you're on a free plan. (Pages needs a public repo on the free plan.)
2. On github.com, open the repo and go to **Settings → Pages**. Under "Build and deployment", choose **Deploy from a branch**, then **main** / **/(root)**, and save.
3. After a minute your site is live at `https://<your-username>.github.io/<repo-name>/`.

### 3. Tell Supabase your site's address

In Supabase, open **Authentication → URL Configuration**:
- Set **Site URL** to your GitHub Pages address.
- Add the same address to **Redirect URLs**.

This makes the links in confirmation and password-reset emails bring you back to your site.

### 4. Run your league

1. Open your site, go to **League Setup**, and click **Create account**. Confirm your email, then sign in.
2. Click **Publish this league**, or **Start a blank league**, and fill in the players and their picks. Changes save automatically.
3. Copy the league link (`…?league=abc12345`) and send it to your league. Only you can edit it.

To update the site later, commit and push in GitHub Desktop, and Pages redeploys on its own.

---

## Backup data source

survivoR is updated by one volunteer and sometimes falls behind. If its last update is **more than 10 days old**, the site also reads `data/backup-latest.json`. That file has the same tables for the two newest seasons, built from the [Survivor Stats DB](https://survivorstatsdb.com/download) spreadsheet. For any season where the backup has more episodes, its rows replace survivoR's, and the header badge says so. Once survivoR catches up, the site switches back automatically.

The spreadsheet can't be read straight from the browser (its server blocks other sites), so a GitHub Action rebuilds the file instead: [`.github/workflows/backup-data.yml`](.github/workflows/backup-data.yml) runs [`scripts/build_backup_data.py`](scripts/build_backup_data.py) every 6 hours and commits the file only when the spreadsheet has changed. To run it right away, go to the repo's **Actions** tab → **Update backup season data** → **Run workflow**.

Because the Action commits to `main`, click **Fetch origin / Pull** in GitHub Desktop before pushing your own changes.

## Run it on your computer

```
python -m http.server 8123
```

Then open <http://localhost:8123>. If `config.js` is left empty, accounts are switched off and the league is saved in that browser only.

## League rules

- Every player drafts 3 castaways and 1 backup. You can change the number of players.
- The backup subs in only after the merge, once a starter has left the game:
  - If a starter is voted out after the merge, the backup counts from the next episode on.
  - If a starter was already out before the merge, the backup joins at the merge episode.
- The scoring values can be edited in League Setup. The defaults are in `js/scoring.js`.

## Odds

The **Odds & Projections** tab combines two things:
1. **Hard bounds**: each team's maximum and minimum possible final score. Places that are mathematically locked show exactly 100%, and impossible places show exactly 0%.
2. **A Monte Carlo simulation** of the rest of the season, 20k runs by default. It models immunity weighted by each castaway's challenge record, boots, idols, journeys, fire-making and final tribal. Base rates come from this season blended with the previous ~6 seasons.
3. **The edit.** Confessional counts (from survivoR) give each castaway an edit score: their share of each episode's confessionals compared with the average castaway. Across past seasons, finalists with bigger edits won much more often, but the edit didn't predict who gets voted out. So the simulator uses it only at final tribal, where a finalist's chance of winning is proportional to edit^β. The site refits β from past seasons each time it loads (about 2.5). You can switch this off with "Factor in the edit" on the Odds tab.
4. **Votes.** After the merge, boots are weighted by voting threat: being on the wrong side of the last vote, votes received so far, and how much of the game is from your original tribe. The weights are fitted on about 250 post-merge tribals from past seasons, and the site refits them each time it loads. On those seasons the model's top pick went home about 1.6× as often as chance. Before the merge these signals didn't help, so pre-merge boots stay random. You can switch this off with "Factor in the votes".

## Files

| File | Purpose |
|---|---|
| `config.js` | Supabase URL and anon key (blank = accounts off) |
| `supabase/schema.sql` | Database table and security rules |
| `js/cloud.js` | Sign-in and league save, load and delete |
| `js/data.js` | Fetches the survivoR tables (plus the backup source when survivoR is stale) and builds one season's slice, plus priors from past seasons |
| `scripts/build_backup_data.py` | Converts the Survivor Stats DB spreadsheet into `data/backup-latest.json` |
| `.github/workflows/backup-data.yml` | Runs that script every 6 hours and commits changes |
| `js/photos.js` | Looks up castaway photos (Survivor Wiki API) with fallbacks |
| `js/scoring.js` | Turns raw tables into scoring events, then scores teams and applies the backup rule |
| `js/sim.js` | Score bounds, place ranges and the Monte Carlo simulator |
| `js/charts.js` | Small SVG charts |
| `js/app.js` | UI, tabs, league setup and the commissioner panel |
