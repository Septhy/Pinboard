# Pinboard

A private, light-blue pinboard for a group of friends. Pin pictures and video clips anywhere on one big board, stick notes on them, and draw on them with your finger. Everyone sees changes live. It's built for iPhone and Android browsers, and it also works on a computer.

- **Private.** Friends type the board password once on their phone, then pick a name. Without the password, the link only shows a sign-in screen; pictures and clips sit in a locked storage bucket.
- **Free.** The site is hosted on GitHub Pages and the data on Supabase's free plan.
- **One big board.** Pinch to zoom, drag to look around, and ⛶ to see everything at once.
- **Live.** When anyone moves or resizes a picture, everyone else watches it slide, with a "Sam is moving this" label. New notes and drawings show up without reloading.
- **No app store.** Friends open the link. To use it like an app, add it to the home screen: on iPhone, Share → *Add to Home Screen*; on Android, ⋮ → *Add to Home screen*.

## How to use it

| | |
|---|---|
| **Add** | Take a photo or video, or choose one. It's pinned in the middle of what you're looking at. |
| **Move** | Drag the empty board to look around, and pinch to zoom. Drag any picture to move it; it comes to the front. Tap a picture to select it, then drag a blue corner or pinch it with two fingers to resize it (pinching also tilts it). Tap a video to open it in the player (one clip at a time, with play, pause and scrub controls; ✕ closes it). |
| **Note** | Tap anywhere to stick a note: on a picture (it moves and resizes with the picture) or on the board. Drag your own notes to move them, even from one picture to another. Tap a note to read, edit or delete it. |
| **Draw** | Draw with one finger, on a picture or on the board. Use two fingers to move around while drawing. ↶ undoes your last line. |
| **Comments** | Every picture and clip has its own comment thread. Tap a post, then **💬** in the bar at the top, or tap the 💬 bubble under any post that already has comments. New comments show up for everyone straight away, and you can delete your own. |
| **Rename the board** | Tap the board's name at the top left (or ⋮ → *Rename the board*). Everyone sees the new name straight away. |
| **日本語 / English** | Switch the whole board between English and Japanese: **日本語** on the sign-in screen, or ⋮ → **日本語で表示** (**Show in English** to switch back). Each phone remembers its choice, and phones set to Japanese start in Japanese. Captions, notes, comments and the board's name stay as people wrote them. |
| **Timeline** | Tap 🕒 on the right. Drag the two handles on the time line to choose a window: little date bubbles show where each handle is. Drag the blue part between them to slide the window along, or tap the line to jump there. Things from that time stay bright; everything else fades behind them and can't be tapped. **Day / Week / Month / Year** zooms the line and sets what the handles snap to; ‹ › step the window along; **Dates…** lets you type exact dates; **All** shows everything. Marks on the line show where posts are. |
| **Dates** | Every picture, video, note and line has a date. Photos and videos use the date they were taken when the file has one (otherwise the upload time), and you can change it before pinning. Change it later with **📅**: tap a picture, tap a note, or tap a line in **Move** mode. Notes and lines on a picture follow its date unless you give them their own. |

Anyone in the group can move and resize any picture. The site only offers to edit or delete notes, lines, comments and pictures posted under your own name. Everyone shares one group login, so this rests on trust between friends rather than on the database.

## Saving pictures and clips

The board makes saving hard but can't make it impossible. Long-press and right-click "Save image" / "Download video", dragging, picture-in-picture and casting are turned off, and each file's private link stops working after an hour (the board renews links while it's open). Screenshots and screen recordings can't be blocked by any website, so only share the password with people you trust.

## Setup (about 10 minutes, once)

### 1. Supabase (the private storage)
1. Sign up at <https://supabase.com> (free) and create a **New project**.
2. Open **SQL Editor → New query**, paste in all of [`supabase/schema.sql`](supabase/schema.sql), and press **Run**. It is safe to run again after an update.
3. Go to **Authentication → Sign In / Providers** and turn **off** “Allow new users to sign up”.
4. Create the shared group login: **Authentication → Users → Add user → Create new user**.
   - Email: `pinboard-group@example.com` (it's never emailed; it only has to match `GROUP_EMAIL` in `js/config.js`).
   - Password: `pinboard-` followed by your board password. For example, if friends will type `1234`, enter `pinboard-1234`.
   - Tick **Auto Confirm User**, then **Create user**.
5. Copy the **Project URL** and the **anon public** key from **Project Settings → API Keys** into [`js/config.js`](js/config.js). Never use the `service_role` / secret key.

### 2. GitHub Pages (the website)
Make the repository public (**Settings → General → Change visibility**), then go to **Settings → Pages** and choose **Deploy from a branch → `main` / `(root)`**. The site appears at `https://<username>.github.io/<repo-name>/`.

> Only the website's code is public. The board password isn't in this repository; it lives only in your Supabase project. Don't write it into any file here.

### 3. Share it
Send friends the link and the password. They type it once per phone, pick a name, and they're in.

### Changing the board password
A short number is easy to guess, so a longer password is safer. In Supabase, open **SQL Editor** and run this, putting your new password after `pinboard-`:

```sql
update auth.users
set encrypted_password = crypt('pinboard-NEWPASSWORD', gen_salt('bf'))
where email = 'pinboard-group@example.com';
```

Phones that are already signed in stay in. If the new password contains letters, set `PASSWORD_IS_NUMBER` to `false` in `js/config.js` so phones show the normal keyboard.

## Free-plan limits (check Supabase's pricing page; these change)
- About 1 GB of file storage. Pictures are shrunk to 1600 px before upload, roughly 200–400 KB each, so that's a few thousand pictures.
- **Videos take much more room.** A minute of phone video is often 50–150 MB, and each file can be at most 50 MB, so short clips (roughly 10–30 seconds) work best. Ten or twenty clips can fill the free 1 GB. Supabase's paid plan has far more space if you need it.
- iPhones save video as `.mov`. Most Android phones and computers play these fine, but some older Android phones may not.
- A free project pauses after about a week with no visits. Open the Supabase dashboard and press *Restore* to wake it up.

## Trying it without Supabase
If `js/config.js` is left empty, the site runs as a **demo**. Everything is saved in your own browser and nothing is uploaded. Open it in two tabs side by side to see live moving. The demo can only keep very short clips. To try it on your computer:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Files
| File | What it is |
|---|---|
| `index.html` | All the screens |
| `css/style.css` | The cork-board look, phone layout |
| `js/app.js` | The board: zooming, moving, resizing, notes, drawing, video, live updates |
| `js/backend.js` | Talks to Supabase (or the local demo) |
| `js/config.js` | Your Supabase URL and key |
| `js/i18n.js` | Every word the app shows, in English and Japanese |
| `supabase/schema.sql` | Database, storage and privacy rules |
| `tools/bump-version.sh` | Run before committing a change: gives the files a new version so phones never mix old and new copies |
