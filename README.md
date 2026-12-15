# T3 Code for FruitBasket

The [phone client](reader.jsx) mounts T3 mobile’s [HomeScreen](home/index.jsx), [ThreadFeed](feed/index.jsx) and [ThreadComposer](composer/index.jsx) through the [FruitBasket React Native SDK](https://github.com/hadobedo/FruitBasket/blob/v0.3.0/sdk/react-native/README.md). The [mobile profile](mobile/profile.cjs) uses an unchanged [upstream checkout](https://github.com/pingdotgg/t3code/tree/6805981a7bab4fed548013aa1d05d34622e972d6). The [desktop tests](check.py) use the same app with a local T3 fixture.

FruitBasket supplies controller navigation, text entry, confirmation menus and networking. The phone mounts five chats or ten transcript rows at a time. Tool summaries appear as text in the feed. The [Android popup menu](https://github.com/pingdotgg/t3code/blob/6805981a7bab4fed548013aa1d05d34622e972d6/apps/mobile/src/components/ui/MenuPopup.android.tsx) uses [FruitBasket’s Compose adapter](https://github.com/hadobedo/FruitBasket/blob/v0.3.0/sdk/react-native/compose.jsx).

## Build

Use Linux with the [FruitBasket SDK](https://github.com/hadobedo/FruitBasket) checked out next to this repository. Follow its [React Native setup](https://github.com/hadobedo/FruitBasket/blob/v0.3.0/sdk/react-native/README.md) first. Install rsvg-convert and keep the same TMPDIR, RNPS5 and PS5_PAYLOAD_SDK in this shell. Run from the port root.

```sh
export FRUITBASKET="$(realpath ../FruitBasket)"
bash "$FRUITBASKET/sdk/react-native/bootstrap.sh"
./setup.sh
make test check
make release T3_HOST=192.168.1.111 T3_PORT=3773
```

Replace the example address with your T3 server's LAN IPv4 address. [Setup](setup.sh) checks out the [pinned upstream revision](upstream.rev) and installs the locked mobile dependencies. Set T3_SOURCE to an absolute checkout path to use an existing copy. Use a fresh build directory when switching SDK versions.

For one session run `build/t3reader.elf`. To install, use `build/install-t3reader.elf`. No second renderer is needed. Read the [LAN warning](#direct-connection-on-a-trusted-lan) before pairing.

## Controls

Open **T3 Code → Open** on the phone.

- Up and Down select chats across projects. Hold to speed up. L1 and R1 jump six chats or scroll a page in a conversation. Right opens the selection. Left goes back.
- Threads open at the latest reply. Scroll up to pause updates. Keep pressing Up at the top to load earlier messages. Press Right to return to the latest reply and resume updates.
- Left returns to the thread list. Left on Chats opens search and filters. Choose **Projects** to show one project, or **All chats / refresh** to reload.

[The React screen](reader.jsx) runs inside the app on the PS5. It checks the open conversation every three seconds while following the latest reply. Messages appear in time order. Long replies continue across screens. Consecutive tool calls share one row. Press Right at the latest reply and choose **Show tool activity** to see individual steps. Choose **Collapse tool activity** to group them again. The portrait layout uses [T3 mobile’s dark theme](https://github.com/pingdotgg/t3code/blob/6805981a7bab4fed548013aa1d05d34622e972d6/apps/mobile/generated-uniwind-themes.css). [Markdown](https://github.com/hadobedo/FruitBasket/blob/v0.3.0/sdk/react-native/markdown.jsx) supports headings, emphasis, quotes, lists, code and link destinations. Links do not open. Long or complex sections can fall back to plain text. The font supports printable ASCII.

## Attachments

To send a file or picture, put it in `/data/fruitbasket/apps/t3reader/uploads` on the PS5. Write a message, then press Right on the preview and choose **Attach file**. Pick one file, check its name and size, then press Right and choose **Send** or **Create and send**. You can also choose **Remove file** before sending. Only the selected copy is uploaded, even if you replace the file on disk before sending.

The picker accepts regular files from 1 byte through 2 MiB, with visible ASCII names up to 100 characters. It skips hidden files, folders and links. PNG and JPEG files are sent as images. The LAN connection is unencrypted, so avoid sending sensitive files.

At the latest reply, press Right and choose **Attachments** to browse files from the loaded conversation. Right opens a [preview](media.jsx) or advances to the next part of a long document. Left returns to the file list.

The app can preview PNG and JPEG images up to 2 MiB and four megapixels, and text, Markdown or JSON up to 64 KiB. Markdown also displays simple tables of two to four columns, task lists and dividers. For files up to 2 MiB, the phone can also extract text from simple PDFs and show MP4 or MOV details and embedded covers. Use desktop T3 for full PDF pages, scans, encrypted documents and video playback.

## Navigation and new threads

Press Up on the first chat to focus the bottom bar. Up and Down move between actions. Right selects and Left returns to the list. Press L1 on the first row or R1 on the last to focus the current tab. While the bar is focused, L1 and R1 switch lists directly. In direct mode, tabs remember your selection and filters until you refresh Chats. Select the active tab again to reset its list. On the gateway, Pulls shows chats with linked pull requests. Settings lets you change how tools are grouped and refresh chats.

In [direct mode](#direct-connection-on-a-trusted-lan), choose **New thread**, pick an existing project, provider and model, then enter your first message. Review the project, provider, model and message. Press Right and choose **Create and send**. Cancel is selected first. Editing or cancelling leaves the server untouched.

The phone starts the thread in the project root with approvals required. The [launch request](direct.js) includes the first message. If the connection drops and the launch is unconfirmed, refresh Chats before trying again. The server may have received it.

The phone uses upstream [AndroidWorkspaceNavigation](https://github.com/pingdotgg/t3code/blob/6805981a7bab4fed548013aa1d05d34622e972d6/apps/mobile/src/features/layout/workspace/AndroidWorkspaceNavigation.android.tsx) and its tab reducer. [FruitBasket draws the native bar](mobile/tabs.jsx). Settings apply until the app exits. You can pause live updates, change the default Usage period, check provider status and see connection permissions. Provider and connection details are read-only.

On a direct connection, Usage shows tokens and cost by provider. Press Right on a provider to see costs and tokens by model and day. Press Left for today or the last 7, 30 or 90 days in UTC. Select the same period again to refresh. Issues shows open issues from trackers configured in T3. Press Right for the description and comments, or Left for filters and the next page when available. Press Right in an issue for the next part, earlier comments or a refresh. Long descriptions and comments appear in parts. Where the tracker allows comments, choose Add comment, type your message and review it. Right opens the confirmation menu on Cancel. Choose Post comment to publish. For trackers with two audiences, choose Internal note or Public reply first. If posting is unconfirmed, refresh the issue before trying again.

Pulls lists pull requests from T3. Left filters by state or opens the next page. Right shows the description, branches, file and line counts, review status and up to twelve checks. Press Right again to read the discussion or view the diff. You can comment, approve or request changes when the host allows it. Choose **Comment on line** in a diff to select an added or deleted line, or **Reply** on a discussion thread. Reviews need a message and a matching head commit. On eligible pull requests, **Merge** lets you choose a supported method and confirm the current revision. The confirmation menu starts on Cancel.

In Pulls and Issues, press Left to search or filter by involvement. To change an issue’s state, press Right in the issue, select **Change state**, pick one of the tracker’s available states and confirm.

In a thread with a saved checkpoint, open **Thread actions → Thread diff** to read changes through the last available checkpoint. With workspace access enabled, choose **Workspace files** to browse folders and read text or Markdown. Press Right for the next part and Left to go back. Files are read-only.

## Messaging and approvals

With write access, press Right at the latest reply to open thread actions. While reading history, press Right once to return to live updates first.

- Choose **Write a message** to use the PS5 keyboard. If the game keyboard is unavailable, the app shows its own keyboard. Use Up and Down to choose a group, Right to open it, then select a character the same way. Left backs out. Choose Done for a preview. Press Right, choose **Send** or **Edit** with Up or Down, then press Right again. The keyboard accepts up to 255 characters. The preview rejects characters the phone cannot display.
- Select a pending request to read the details. Up and Down scroll. Press Right and choose **Decline** or **Allow once**. The app checks that the same request is still pending before forwarding your decision. Use desktop T3 for other requests.
- Left cancels. Both confirmation menus start on **Cancel**. If T3 does not confirm an action, check the thread before trying again.

In direct mode, choose **Thread actions → Choose model** to see models from the thread’s provider. The checkmark marks the current choice. The new choice goes to T3 only when you confirm a message. T3 may keep it for later messages. Leaving the thread drops any unsent choice.

Direct mode displays up to four recent PNG or JPEG previews per page. Images over 2 MiB, over 4096 pixels on either side or over 4 megapixels show a filename instead. Touch gestures and creating projects are unavailable.

## Direct connection on a trusted LAN

The PS5 connects straight to the T3 address you set when building. Keep T3 running on that PC with network access enabled. The Python gateway, a PC terminal and a companion app are unnecessary. The direct build uses [HTTP and WebSocket](direct.h) with [T3 message and approval handling](direct.js) on the console.

**This connection is unencrypted.** Someone who can observe or change LAN traffic could read your messages, steal the token or change a request. The token can operate tasks and change source control, including repositories and pull requests. Use only on a network where you accept that risk. Choose the address when building the app.

1. In T3 Settings → Sharing & access → Authorized clients, create a pairing link with only **View environment**, **Operate tasks**, **View diagnostics** and **Change source control**.
2. On the phone, open **T3 Code → Open**. Use Up and Down to select a group, Right to open it, then choose a character the same way. Left goes back or erases a character.
3. After all 12 characters, press Right to connect. The code is masked. Revoke **FruitBasket PS5 LAN** in T3 to remove access.


## Remember sign-in

By default you pair again each time the app process starts. In Settings, select **Remember sign-in** and enter a new 12-character local code twice. Pick a random code and keep it separate from your T3 pairing code. The app [encrypts the grant](vault.h) with AES-GCM using a key derived from the local code. It asks for that code next launch. This protects the saved file only. LAN traffic is still unencrypted.

Left on an empty unlock screen lets you pair again. **Sign out** removes the local session. Revoke the client in desktop T3 to invalidate the grant on the server.

## Optional workspace access

For a trusted test network only. Building with `WORKSPACE=1` adds file browsing and a terminal. This build needs **View files**, **View terminals** and **Use terminals** in addition to the four permissions above. Pair again after changing permissions. Anyone who obtains this grant can operate a terminal on the server.

Choose **Terminal** under thread actions to open the thread's FruitBasket terminal. The phone refreshes the latest output while live updates are on. Press Right to refresh manually, enter a command or send a control key such as Ctrl+C. Confirm each input before sending it. The terminal shows a short history with basic cursor movement. Full-screen terminal programs and editing workspace files are unsupported.

## Tests and updates

[Desktop checks](check.py) use a [loopback server](direct_fixture.py) and synthetic data. They enable workspace features even for a default build. [CI](.github/workflows/port.yml) checks the pinned revision and upstream main separately. Only the pinned job uploads an installer. CI needs the public FruitBasket v0.3.0 tag. To update the pin, change upstream.rev in a branch, use a fresh T3_SOURCE, run setup and test both desktop and console builds.
