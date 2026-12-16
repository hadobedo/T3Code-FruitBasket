# Using T3 Code on the PS5

Build and pair the app

## Controls

Open **T3 Code** on the phone.

- Up and Down move the highlight. Hold to speed up. Cross opens or picks what's highlighted. Left goes back one step. Circle should do the same. On the chat list and the pairing screen, Circle closes the app.
- The line at the bottom shows what each button does on the current screen. In a menu, it names the highlighted choice. In menus and conversations Right works like Cross.
- On a list, L1 and R1 switch between Chats, Pulls or Issues, Usage and Settings. R1 stops at Settings. L1 returns to Usage. Each list keeps its place. In a conversation or a long page, L1 and R1 scroll a page.
- Threads open at the latest reply. Scroll up to pause updates. Keep pressing Up at the top to load earlier messages. Press Cross or Right to return to the latest reply and resume updates.
- Left returns to the thread list. Press Up twice from the first chat to reach search and filters. Choose **Projects** to show one project, or **All chats / refresh** to reload.
- Square, Triangle, L2/R2 and the stick clicks do nothing in the app. The game still gets those buttons while the phone is open, so a shortcut there could also make your character do something.

With **Live updates** on, Chats checks for changes in the background while the list is idle. Settled threads drop out of the list. Your highlight follows the selected thread as other rows move. Allow about six seconds after returning to Chats. Open menus pause list updates.

An open conversation checks for replies every three seconds while following the latest reply. Messages appear in time order. Long replies continue across screens. Consecutive tool calls share one row. Press Right at the latest reply and choose **Show tool activity** to see individual steps. Choose **Collapse tool activity** to group them again. The portrait layout uses [T3 mobile’s dark theme](https://github.com/pingdotgg/t3code/blob/6805981a7bab4fed548013aa1d05d34622e972d6/apps/mobile/generated-uniwind-themes.css). [Markdown](https://github.com/hadobedo/FruitBasket/blob/v0.3.0/sdk/react-native/markdown.jsx) supports headings, emphasis, quotes, lists, code and link destinations. Links do not open. Long or complex sections can fall back to plain text. The font supports printable ASCII.

## Attachments

To send a file or picture, put it in `/data/fruitbasket/apps/t3reader/uploads` on the PS5. Write a message, then press Right on the preview and choose **Attach file**. Pick one file, check its name and size, then press Right and choose **Send** or **Create and send**. You can also choose **Remove file** before sending. Only the selected copy is uploaded, even if you replace the file on disk before sending.

The picker accepts regular files from 1 byte through 2 MiB, with visible ASCII names up to 100 characters. It skips hidden files, folders and links. PNG and JPEG files are sent as images. The LAN connection is unencrypted, so avoid sending sensitive files.

At the latest reply, press Right and choose **Attachments** to browse files from the loaded conversation. Right opens a preview or moves to the next part of a long document. Left returns to the file list.

The app can preview PNG and JPEG images up to 2 MiB and four megapixels, and text, Markdown or JSON up to 64 KiB. Markdown also displays simple tables of two to four columns, task lists and dividers. For files up to 2 MiB, the phone can also extract text from simple PDFs and show MP4 or MOV details and embedded covers. Use desktop T3 for full PDF pages, scans, encrypted documents and video playback.

## Tabs and new threads

On Pulls, Issues or Usage, press Up from the first row to reach the filters. Move with Left and Right, pick with Cross and return to the list with Down or Circle. On Usage you can switch between cost, tokens and provider limits.

Pulls and Issues share one spot in the bottom bar. On either one, press Up from the filters to highlight the list name at the top, then Cross to pick **Pull requests** or **Issues**. The bar and L1/R1 keep going to the one you picked last.

On Chats, press Up on the first row to highlight **New thread**, and Up again for the search and filter button. Cross opens either one. Your search and filters stay put.

Press Down on the last row to reach the bottom bar. Left and Right move along it and stop at the ends. Cross opens the highlighted tab or **Settings**. Up or Circle goes back to the row you were on.

Tabs remember your selection and filters until you refresh Chats. The app starts loading open pull requests while you’re on Chats. It keeps complete lists for five minutes. You can switch tabs during a refresh. Open the filters on Pulls and choose **Refresh** to check again with the same filters. Select the active tab again to reset its list. Pulls, Issues and Usage open right away and say Loading until their list arrives. If one can't load, the tab still opens and says why. Cross tries again and Circle goes back. Settings lets you change how tools are grouped and refresh chats.

### Start a thread

Choose **New thread** above your chats, pick an existing project, provider and model, then enter your first message. Review the project, provider, model and message. Press Right and choose **Create and send**. Cancel is selected first. Editing or cancelling leaves the server untouched.

New threads start in the project root with approvals required. If the connection drops and the launch is unconfirmed, refresh Chats before trying again. The server may have received it.

Settings apply until the app exits. You can pause live updates, change the default Usage period, check provider status and see connection permissions. Provider and connection details are read-only.

### Usage

Usage shows tokens and cost by provider. Press Cross on a provider to see costs and tokens by model and day. Use the filters at the top for today or the last 7, 30 or 90 days in UTC. Select the same period again to refresh.

### Issues

Issues shows open issues from trackers configured in T3. Press Cross for the description and comments, or use the filters at the top for the next page when available. Press Right in an issue for the next part, earlier comments or a refresh. Long descriptions and comments appear in parts. Where the tracker allows comments, choose Add comment, type your message and review it. Right opens the confirmation menu on Cancel. Choose Post comment to publish. For trackers with two audiences, choose Internal note or Public reply first. If posting is unconfirmed, refresh the issue before trying again.

### Pull requests

The filters at the top pick a state or open the next page. Cross shows the description, branches, file and line counts, review status and up to twelve checks. Press Right again to read the discussion or view the diff. You can comment, approve or request changes when the host allows it. Choose **Comment on line** in a diff to select an added or deleted line, or **Reply** on a discussion thread. Reviews need a message and a matching head commit. On eligible pull requests, **Merge** lets you choose a supported method and confirm the current revision. The confirmation menu starts on Cancel.

In Pulls and Issues, use the filters at the top to search or filter by involvement. To change an issue’s state, press Right in the issue, select **Change state**, pick one of the tracker’s available states and confirm.

### Thread changes

In a thread with a saved checkpoint, open **Thread actions → Thread diff** to read changes through the last available checkpoint. With workspace access enabled, choose **Workspace files** to browse folders and read text or Markdown. Press Right for the next part and Left to go back. Files are read-only.

## Messaging and approvals

With write access, press Right at the latest reply to open thread actions. While reading history, press Right once to return to live updates first.

- Choose **Write a message** to use the PS5 keyboard. If the game keyboard is unavailable, the app shows its own keyboard. Use Up and Down to choose a group, Right to open it, then select a character the same way. L1 erases and R1 adds a space. Left backs out of a group, and with text typed it shows the preview instead of throwing the text away. Choose Done for a preview. Press Right, choose **Send** or **Edit** with Up or Down, then press Right again. The keyboard accepts up to 255 characters. The preview rejects characters the phone cannot display.
- Select a pending request to read the details. Up and Down scroll. Press Right and choose **Decline** or **Allow once**. The app checks that the same request is still pending before forwarding your decision. Use desktop T3 for other requests.
- Left goes back one step. On a confirmation menu it returns to the preview. Confirmation menus start on **Cancel** and Up there doesn't wrap around to the action. If T3 does not confirm an action, check the thread before trying again.

Choose **Thread actions → Choose model** to see models from the thread’s provider. The checkmark marks the current choice. The new choice goes to T3 only when you confirm a message. T3 may keep it for later messages. Leaving the thread drops any unsent choice.

The phone displays up to four recent PNG or JPEG previews per page. Images over 2 MiB, over 4096 pixels on either side or over 4 megapixels show a filename instead. Touch gestures and creating projects are unavailable.

## Direct connection on a trusted LAN

The PS5 connects to the address you enter on the phone. Choose **Change address** on the pairing screen to edit it. Keep T3 running on that PC with network access enabled.

**This connection is unencrypted.** Someone who can observe or change LAN traffic could read your messages, steal the token or change a request. The token can operate tasks and change source control, including repositories and pull requests. Use only on a network where you accept that risk.

1. In T3 Settings → Sharing & access → Authorized clients, create a new pairing link with only **View environment**, **Operate tasks**, **View diagnostics and usage** and **Change source control**. Make a fresh link each time you pair. Don't use the code `t3 serve` prints when it starts: that sign-in only lasts an hour and can't renew.
2. Enter your PC’s IPv4 address and T3 port on the phone. Use **PS5 keyboard** for the address and pairing code. For D-pad entry, use Up and Down to select a group, then Cross to open it and pick a character. Left goes back or erases a character.
3. After all 12 characters, press Cross or Right to connect. The code is masked. The console shows up in Authorized clients as **FruitBasket PS5 LAN**, or as the client label you typed when making the link. Revoke it there to remove access.


## Remember this console

By default you pair again each time the app starts. After pairing, the app asks **Keep sign-in?** **Not now** is selected first. You can change this later in Settings → **Remember this console**.

- **Lock with a local code**: enter a new 12-character code twice. Pick random characters and don't reuse your T3 pairing code. Next start, the app asks for that code instead of a pairing code. The app encrypts the sign-in with a key made from your code and never saves it unlocked.
- **Stay signed in on this PS5**: no code. The app reconnects by itself after it restarts. **Anyone who can copy files from this PS5 can copy this sign-in and use T3 as you, and nothing locks it per user.** The app shows this warning and starts on **Cancel** before saving anything. Only offered when your T3 can renew sessions for this console. Older T3 versions only get the local code. A sign-in from the `t3 serve` startup code still ends after an hour, even if this option shows up, so pair with a regular pairing link first.

Either way the saved sign-in only works with the T3 address you paired with, and it only protects the saved file. LAN traffic is still unencrypted.

- When pairing, the PS5 makes a new key of its own and T3 ties the session to it, so a copied token alone is useless without that key. T3 gives out a new token every hour while you use the app. Idle for 30 days and T3 ends the session, so you pair again.
- If T3 is offline when the app starts, it shows Connection lost. Press Cross or Right to try again. Your saved sign-in stays.
- If the PS5 clock is off by more than 5 minutes, T3 refuses the request. The app asks you to check the date and time and keeps your sign-in.
- If you revoke the client in desktop T3 or the session runs out, the app deletes the saved sign-in and asks you to pair again.
- A wrong local code or a mistyped pairing code keeps the saved sign-in. Left on an empty unlock screen lets you pair instead, which replaces it.
- If you change the T3 address, it asks you to pair and replaces the old saved sign-in.

**Sign out** forgets this console, including the saved sign-in and the key. Revoke **FruitBasket PS5 LAN** (or your own client label) in desktop T3 to end the session on the server too.

## Optional workspace access

For a trusted test network only. Building with `WORKSPACE=1` adds file browsing and a terminal. This build needs **Read files**, **View terminals** and **Use terminals** in addition to the four permissions above. Pair again after changing permissions. Anyone who obtains this grant can operate a terminal on the server.

Choose **Terminal** under thread actions to open the thread's FruitBasket terminal. The phone refreshes the latest output while live updates are on. Press Right to refresh manually, enter a command or send a control key such as Ctrl+C. Confirm each input before sending it. The terminal shows a short history with basic cursor movement. Full-screen terminal programs and editing workspace files are unsupported.
