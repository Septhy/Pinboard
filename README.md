# Pinboard

A private, light-blue pinboard for a group of friends. Pin pictures and video clips anywhere on one big board, stick notes on them, and draw on them with your finger. Everyone sees changes live. It's built for iPhone and Android browsers, and it also works on a computer.

- **Private.** Only people you invite can sign in. Pictures and clips are kept in a locked storage bucket, and nobody else can see them, even with the link.
- **Free.** The site is hosted on GitHub Pages and the data on Supabase's free plan.
- **One big board.** Pinch to zoom, drag to look around, and ⛶ to see everything at once.
- **Live.** When anyone moves or resizes a picture, everyone else watches it slide, with a "Sam is moving this" label. New notes and drawings show up without reloading.
- **No app store.** Friends open the link. To use it like an app, add it to the home screen: on iPhone, Share → *Add to Home Screen*; on Android, ⋮ → *Add to Home screen*.

## How to use it

| | |
|---|---|
| **Add** | Take a photo or video, or choose one. It's pinned in the middle of what you're looking at. |
| **Move** | Drag the empty board to look around, and pinch to zoom. Drag any picture to move it; it comes to the front. Tap a picture to select it, then drag a blue corner or pinch it with two fingers to resize it (pinching also tilts it). Tap a video to play or pause it. |
| **Note** | Tap anywhere to stick a note: on a picture (it moves and resizes with the picture) or on the board. Drag your own notes to move them, even from one picture to another. Tap a note to read, edit or delete it. |
| **Draw** | Draw with one finger, on a picture or on the board. Use two fingers to move around while drawing. ↶ undoes your last line. |

Anyone in the group can move and resize any picture. Captions, notes and drawings can only be changed or deleted by the person who made them, and only the person who posted a picture can delete it.

## Setup (about 15 minutes, once)

### 1. Create the Supabase project (the private storage)
1. Sign up at <https://supabase.com> (free) and create a **New project**. Pick any name and a strong database password.
2. Open **SQL Editor → New query**, paste in all of [`supabase/schema.sql`](supabase/schema.sql), and press **Run**. This creates the tables, the private picture bucket and all the privacy rules.
3. Go to **Authentication → Sign In / Providers** and turn **off** “Allow new users to sign up”. After this, only people you invite can get in.
4. Go to **Project Settings → API** and copy the **Project URL** and the **anon public** key. Never use the `service_role` key on the site.

### 2. Put the site online with GitHub Pages
1. In this repository, edit [`js/config.js`](js/config.js) and paste in the URL and the anon key. You can also change `BOARD_TITLE`.
2. Go to **Settings → Pages → Build and deployment**, choose *Deploy from a branch*, then select `main` and `/ (root)`. A minute later the site is at `https://<your-username>.github.io/<repo-name>/`.
3. Back in Supabase, open **Authentication → URL Configuration**. Set **Site URL** to that address and add it under **Redirect URLs** too. The invite and password-reset emails send people there.

> The repository can be public. It only holds the website's code; the photos, notes and drawings live in Supabase behind the login. The anon key is designed to be public. The privacy rules in `schema.sql` are what protect your data. (GitHub Pages from a *private* repository needs a paid GitHub plan.)

### 3. Invite your friends
In Supabase, go to **Authentication → Users → Invite user** and enter each friend's email. They tap the link in the email, choose a password, pick a name, and they're in.

To remove someone, delete them under **Authentication → Users**. As the project owner, you can also delete anything from the **Table Editor** and **Storage** pages.

## Free-plan limits (check Supabase's pricing page; these change)
- About 1 GB of file storage. Pictures are shrunk to 1600 px before upload, roughly 200–400 KB each, so that's a few thousand pictures.
- **Videos take much more room.** A minute of phone video is often 50–150 MB, and each file can be at most 50 MB, so short clips (roughly 10–30 seconds) work best. Ten or twenty clips can fill the free 1 GB. Supabase's paid plan has far more space if you need it.
- iPhones save video as `.mov`. Most Android phones and computers play these fine, but some older Android phones may not.
- A free project pauses after about a week with no visits. Open the Supabase dashboard and press *Restore* to wake it up.
- Supabase's built-in email sender only sends a few emails per hour. That's fine for inviting a handful of friends now and then.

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
| `supabase/schema.sql` | Database, storage and privacy rules |
