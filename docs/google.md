# Google Calendar and Drive (R6 step 7)

Study tree can put your study plan into Google Calendar and save a topic's notes in Google Drive as a Google Doc.
It talks to Google's own MCP servers for Calendar and Drive. Nothing is sent until you press a button that says
what will be written.

You set this up once, in your own Google Cloud project. It is free. It takes about ten minutes.

## What study tree asks Google for

| Permission | Why |
|---|---|
| `calendar.events` | To add one all-day event for each study day, and one for the exam. |
| `drive.file` | To make the notes Docs. With this permission study tree sees only the files it made, not the rest of your Drive. |

The events show as free, with no reminders and no guests. Google does not ask for an extra approval for these: a
private event or a private file needs none.

## 1. Make the OAuth client (the quick way: personal mode)

Google has a quick setup for one person's own account. It needs no app review and no consent-screen setup.

1. Open the personal mode page in Google Cloud:
   https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true
2. Under **Select Project**, choose **Create a new project**. Call it `study-tree`.
3. Give the client a **Name**, for example `study tree`. Leave **Application type** as **Web application**.
4. Under **Authorized redirect URIs**, press **+ Add URI** and enter exactly:
   `http://127.0.0.1:4310/api/google/callback`
5. Check that **Use this client for an AI-powered agent** is ticked. Google's MCP servers refuse clients without it.
6. Tick **I agree to the Google API Services: User Data Policy** and press **Continue**. Google turns on the
   Calendar, Drive and Docs APIs and their MCP servers, and makes the client.
7. Google shows a **Client ID** and a **Client Secret**. Keep that page open for step 2.

If personal mode is not offered to you, use the long way at the end of this page.

## 2. Put the client in study tree's .env (you do this, not Claude)

Open `C:\dev\study-tree\.env` in Notepad and add two lines:

```
GOOGLE_CLIENT_ID=paste the Client ID here
GOOGLE_CLIENT_SECRET=paste the Client Secret here
```

Save the file. Do not paste these into a chat. Then restart study tree (`pnpm dev`). The first line the API prints
now ends with `Google: set up, not connected`.

## 3. Connect

1. Open study tree, go to **My books**, and open a subject that has a saved study plan.
2. Under the plan, press **Connect Google Calendar and Drive**.
3. Google's own page opens. Choose your account. Google may warn that the app is not verified: it is your own
   app, so choose to continue. Tick both permissions and allow.
4. Google sends you back to My books, which says **Google is connected**.

Study tree keeps the sign-in in `data\google-token.json`, next to the database folder. It is not in the database, so
the daily backup does not copy it to OneDrive. To sign out, press **Disconnect Google**. Study tree then deletes the
file and tells Google to forget the access. You can also remove it yourself in your Google Account, under
**Security > Your connections to third-party apps & services**.

## 4. Use it

- **Put this plan in Google Calendar.** Study tree first says how many events it will add, from which day to which day.
  Nothing is added until you press **Yes, add N events**. If you make a new plan later, the old events stay in your
  calendar. Study tree says so, and you can delete them in Google Calendar.
- **Save to Drive**, next to each learned topic under **Notes to keep**. This makes a Google Doc called
  `Study tree - <subject> - <topic>` in your Drive with the topic's chats, your notes and its revision cards. Press it
  again later for an updated copy: Google makes a new Doc, and the old one stays.

## If something goes wrong

| What you see | What to do |
|---|---|
| "Google is not set up. See docs/google.md." | Step 2: both lines in .env, then restart. |
| "Google's sign-in has ended. Connect Google again." | Press Connect again. A sign-in can end if you removed the access, or if Google expired it. |
| "Google did not give study tree drive.file" (or calendar.events) | Connect again and tick both boxes on Google's page. |
| Google says `redirect_uri_mismatch` | The redirect URI in step 1.4 must be exactly `http://127.0.0.1:4310/api/google/callback`. |
| "Google refused create_event: ... (3 of 12 days were added)" | Some days went in. Press the button again later; it says it would add a second copy, so delete the first ones in Google Calendar first. |

## The long way (if personal mode is not available)

1. Make a project in Google Cloud.
2. Turn on these APIs (APIs & Services > Library): **Google Calendar API**, **Calendar MCP API**, **Google Drive API**,
   **Drive MCP API**.
3. Google Auth Platform > **Branding**: an App name (for example `study tree`) and your email. **Audience**:
   External, and add yourself under **Test users**.
4. **Data Access** > Add or Remove Scopes > add `.../auth/calendar.events` and `.../auth/drive.file`.
5. **Clients** > Create Client > Web application, with the redirect URI from step 1.4, and tick **Use this client for
   an AI-powered agent**.
6. Then steps 2 to 4 above. In this mode Google may end the sign-in after 7 days; press Connect again when asked.

## How it works (for the code)

- `apps/api/src/google.ts`: the sign-in (Google's consent link with offline access, the code exchange, refresh, sign
  out) and the MCP client. It calls `create_event` on https://calendarmcp.googleapis.com/mcp/v1 and `create_file` on
  https://drivemcp.googleapis.com/mcp/v1self over streamable HTTP, with the access token as a Bearer header.
- `apps/api/src/google-routes.ts`: `/api/google`, `/api/google/connect`, `/api/google/callback`,
  `/api/google/disconnect`, `/api/subjects/:id/google`, `/api/subjects/:id/plan/to-calendar`,
  `/api/topics/:id/notes/to-drive`. The table `google_sent` (migration 20) keeps what was sent and its links.
- `apps/api/src/google.test.ts`: tests against a fake Google: an MCP server in memory with Google's tool names and
  fields, and a fake token endpoint.

Google's pages used (read 20 Dec 2026):
https://developers.google.com/workspace/guides/configure-mcp-servers,
https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server,
https://developers.google.com/workspace/calendar/api/v3/reference/mcp/tools_list/create_event,
https://developers.google.com/workspace/drive/api/reference/mcp/tools_list/create_file,
https://developers.google.com/workspace/guides/mcp-elicitation.
