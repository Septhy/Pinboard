# Pinboard

A private cork-board website for a group of friends. Pin pictures, stick notes on them and draw on them with your finger. It's built for iPhone and Android browsers, and it also works on a computer.

- **Private.** Only people you invite can sign in. Pictures are kept in a locked storage bucket, and nobody else can see them, even with the link.
- **Free.** The site is hosted on GitHub Pages and the data on Supabase's free plan.
- **No app store.** Friends open the link. To use it like an app, add it to the home screen: on iPhone, Share → *Add to Home Screen*; on Android, ⋮ → *Add to Home screen*.
- **Live.** New notes and drawings show up for everyone without reloading.

## How to use it

| | |
|---|---|
| **Pin a picture** | Tap the red **+**, then take a photo or choose one. Add a caption if you like. |
| **Look** | Tap a picture to open it. Tap a note to read it. The phone's back button or gesture takes you back to the board. |
| **Note** | Tap anywhere on the picture to pin a note there and pick its colour. Drag your own notes to move them. Tap one to edit or delete it. |
| **Draw** | Draw with your finger. Choose a colour and pen size. ↶ undoes your last line. |

People can only change or delete their own pictures, notes and lines.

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
- A free project pauses after about a week with no visits. Open the Supabase dashboard and press *Restore* to wake it up.
- Supabase's built-in email sender only sends a few emails per hour. That's fine for inviting a handful of friends now and then.

## Trying it without Supabase
If `js/config.js` is left empty, the site runs as a **demo**. Everything is saved in your own browser, and nothing is shared or uploaded. To try it on your computer:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Files
| File | What it is |
|---|---|
| `index.html` | All the screens |
| `css/style.css` | The cork-board look, phone layout |
| `js/app.js` | Board, uploads, notes, drawing |
| `js/backend.js` | Talks to Supabase (or the local demo) |
| `js/config.js` | Your Supabase URL and key |
| `supabase/schema.sql` | Database, storage and privacy rules |
