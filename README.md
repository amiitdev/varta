<div align="center">

# 💬 Varta

**A private, real-time 1-on-1 chat & calling app — WhatsApp-style experience, 100% free-tier stack.**

[![Latest Release](https://img.shields.io/github/v/release/amiitdev/varta?label=latest%20release&color=6EE7B7&style=for-the-badge)](https://github.com/amiitdev/varta/releases/latest)
[![Version](https://img.shields.io/badge/app%20version-1.5.1%20%28code%2024%29-111827?style=for-the-badge)](https://github.com/amiitdev/varta/releases/latest)
[![Expo](https://img.shields.io/badge/Expo-~58.1.5-000000?logo=expo&style=for-the-badge)](https://expo.dev)
[![React Native](https://img.shields.io/badge/React%20Native-0.88.2-61DAFB?logo=react&style=for-the-badge)](https://reactnative.dev)
[![Supabase](https://img.shields.io/badge/Supabase-Auth%20%2B%20Postgres%20%2B%20Realtime-3ECF8E?logo=supabase&style=for-the-badge)](https://supabase.com)

<br/>

| 🔒 End-to-end app privacy | ⚡ Zero-DB typing & presence | 📞 LiveKit WebRTC calls | 🌙 6 AMOLED themes |
| :---: | :---: | :---: | :---: |

</div>

---

## ⬇️ Download — Latest Release

**`v1.5.1` (versionCode 24)** is the latest released version.

| | |
| --- | --- |
| **Release notes & APK** | [**Download varta-v1.5.1.apk**](https://github.com/amiitdev/varta/releases/latest) · [All releases](https://github.com/amiitdev/varta/releases) |
| **Package** | `com.varta.chat` · Android 7.0+ (API 24+) |
| **Signing** | `CN=Expo Chat` · SHA-256 `75fa269cb67068d3cf24a69afe3ac0cab72375caf7f9e113cc2a94cae6a01ad0` |
| **Install from laptop** | `adb install -r varta-v1.5.1.apk` |

> Keep the same release key for future updates (`android/keystore.properties` + `android/app/expo-chat-release.keystore`, both gitignored).

---

## ✨ Everything Varta can do

### 💬 Real-time 1-on-1 conversations
- Instant messaging over **Supabase Realtime** (`postgres_changes`) with pagination (50 messages/page) and ID-based deduplication so optimistic sends, HTTP responses, and realtime events never duplicate.
- **WhatsApp-style bubble interactions:** tap a message (or its timestamp/caption) or its **⋮ three-dot button** for **Message info** (sender, exact date & time, status, attachment, edits) plus **Pin**, **Star**, **Copy**, **Translate**, quick reactions, **Reply**, **Edit** (own, within 15 minutes), **Delete for Me** and **Delete for Everyone**. Both delete options ask **"Are you sure?"** before deleting. Long-press opens the floating emoji reaction bar.
- **Date separators & search:** WhatsApp-style `TODAY` / `YESTERDAY` / `28 DECEMBER 2026` pills between days, short day+month beside older message times, and an in-chat **search** bar (magnifying glass) that searches the full conversation with highlighted matches, result count, next/previous navigation and tap-to-jump that scrolls directly to and highlights the matched message (even in long, variable-height histories).
- **Animated jump arrows:** floating bobbing ↓ and ↑ buttons let you jump straight to the **latest message** or to the **uppermost (oldest) message**, loading remaining history when needed.
- **Pinned & starred messages:** pinned banner at the top of the chat, tap-to-jump, plus **Pinned messages** and **Starred messages** lists in the chat header ⋮ menu (per-user, synced via account metadata).
- **Translate:** auto-detects the source language and translates into any of 100+ languages (defaults to device language), with a language picker and an optional **Auto-translate messages** switch that shows inline translations under incoming messages.
- **Delivery ticks:** single grey ✓ (sent / offline), double grey ✓✓ (delivered), double blue ✓✓ (read) with a blue-ticks privacy toggle.
- **Typing… / Online / Last seen** status: Realtime Presence + a throttled `last_seen_at` heartbeat, with a **Hide last seen** privacy toggle (server-enforced via `profile_directory`).
- **Clear chat** hides old messages for you only and resets the conversation feed, so the next message starts a **fresh chat from the top** (stale offline outbox entries are discarded too).

### 📷 Rich media sharing
- Send **photos and videos** directly from the device to Cloudinary (unsigned upload with live progress bar).
- On-device validation & compression: images ≤ 10 MB resized to 1080 px, JPEG q0.7; videos ≤ 60 s / ≤ 50 MB.
- Cached remote media (`expo-file-system` with size/age eviction), full-screen **pinch/double-tap zoomable** photo viewer, and an inline `expo-video` player with native controls + PiP (tap the play button to open the video in **fullscreen**; tap its ⋮ button, timestamp/caption or long-press for message info and actions).

### 📞 Voice & video calling
- **WhatsApp-style compact call control:** one phone button (tap for voice call) with a small chevron dropdown for **Voice call / Video call**, freeing header space; calls launch a **global incoming-call card** with caller avatar, repeating vibration, Accept and Decline.
- **LiveKit Cloud WebRTC** call screen with duration timer, mute, camera toggle, speaker routing, local PiP preview, 45 s ring timeout, busy auto-decline, and remote hang-up handling.
- Room-scoped 2-hour tokens minted by the `livekit-token` Edge Function — API secrets never ship in the app.

### ✋ Chat Requests & invite codes
- **No messaging or calling without approval:** server-enforced (`RLS` + `can_chat_between()` SECURITY DEFINER RPC) on `messages`, `calls`, `transition_call()`, `livekit-token`, delivery receipts, and push notifications. Existing conversations are backfilled as accepted when migration #9 runs.
- **One text-only intro message (max 300 chars, no links/media):** attach it when sending a request; the recipient sees it in **Message Requests (N)** with **Accept / Decline / Block**. Requests can be cancelled while pending, and declined pairs can request again after 24 hours.
- **Discovery:** search by exact username or email (respects `hide_my_email` and blocks), or share your personal `varta://invite/<code>` link from **Settings → Invite & Share** (Copy link, Share, Regenerate). Deep links and pasted codes open the invite screen directly.

### 🛡️ Blocking & privacy
- **⋮ three-dot menu** in the chat header and on every Chats row → **Block / Unblock**, **View contact**, **Clear chat**.
- Blocking is **mutual and server-enforced (RLS)**: blocked pairs cannot message or call each other in either direction; blocked chats and profile photos are hidden; **no notifications** are delivered for blocked contacts; a blocked sender's messages remain at **one grey tick**.
- Manage blocked people anytime in **Settings → Privacy → Blocked contacts**.
- **Avatar visibility** (everyone, nobody, or per-person exceptions), **Hide my email**, **Blue ticks**, and **Hide last seen** toggles — enforced server-side via `profile_directory` and `get_visible_avatars()`.
- **Settings → Privacy → Blocked contacts** also works before the SQL migration is applied via an on-device fallback.

### 🔔 Notifications — recipient only
- **Native Android foreground service (`VartaNotificationService.kt`)** keeps a Supabase Realtime WebSocket alive in the background, catches up missed messages on reconnect, refreshes sessions, and posts native notifications — **no Firebase/FCM or EAS project ID required**.
- Optional **Expo Push** delivery via `pg_net` trigger → `send-message-push` Edge Function.
- **Only the recipient is notified** — the sender never gets a notification for their own outgoing messages. Notifications are skipped for blocked pairs and respect the in-app **Notifications** toggle (plus a permission-test button).

### 📴 Offline-first & reliability
- **Offline outbox:** messages sent without internet stay in the chat with a single grey ✓ and retry automatically on reconnect; cleared chats discard old queued items.
- Auth-state listener, session persistence (`AsyncStorage`), token refresh pause/resume with `AppState`, and automatic startup media-cache cleanup.

### 🎨 Design & accounts
- **6 AMOLED dark themes** — AMOLED Dark (true `#000000`), Midnight Blue, Deep Violet, Crimson Night, Forest Shadow, Graphite Slate — switch live in Settings, saved per device.
- Responsive layout for compact/large phones, tablets, and web.
- **Email/password auth** with a "Confirm your email" state + resend, and **in-app 6-digit forgot-password reset** (no deep links; signs out all devices afterwards).
- **Admin panel** (visible only to accounts in `app_admins`): search users, send reset codes, ban/unban, promote/demote admins, delete accounts, with an append-only audit log.
- **Delete account** with cascading cleanup of profile, messages, calls, and push tokens.
- **Call history tab** with Missed / Incoming / Outgoing sections and live Realtime updates; tap any avatar to view the profile photo.

---

## 🧱 Tech stack

| Layer | Technology |
| --- | --- |
| App | Expo SDK ~58.1.5 · React Native 0.88.2 · Expo Router · TypeScript |
| Backend | Supabase (Auth, Postgres + strict RLS, Realtime, pg_cron, Edge Functions) |
| Calls | LiveKit Cloud + `@livekit/react-native-webrtc` |
| Media | Cloudinary direct unsigned uploads + `expo-image` / `expo-video` |
| Notifications | Native Kotlin foreground Realtime service + optional Expo Push (`pg_net`) |
| Local state | AsyncStorage (theme, chat clears, hidden messages, offline outbox, media cache) |

---

## 📁 Project structure

```text
varta/
├── app/
│   ├── _layout.tsx                  # Auth guard, redirects, notification & delivery sync
│   ├── (auth)/                      # Login, signup, confirm-email, 6-digit password reset
│   ├── (tabs)/
│   │   ├── index.tsx                # Chats list + ⋮ menu (block / clear) + previews
│   │   ├── calls.tsx                # Missed / Incoming / Outgoing call history
│   │   └── settings.tsx             # Profile, themes, privacy, blocked contacts, notifications, admin
│   ├── chat/[userId].tsx            # Conversation, permission gate, composer, ⋮ menu, reactions, clear/block
│   ├── invite/[code].tsx            # Shared invite-code deep link landing screen
│   ├── call/[callId].tsx            # LiveKit voice/video UI
│   └── admin.tsx                    # Admin-only user management
├── components/
│   ├── Avatar.tsx · MessageBubble.tsx · ReactionBar.tsx
│   ├── ChatOptionsSheet.tsx         # WhatsApp-style ⋮ bottom action sheet
│   ├── ProfilePhotoModal.tsx · CallVideoView.tsx · ToastHost.tsx
├── lib/                             # Supabase client, blocks, privacy, chatService, outbox,
│                                     # deliverySync, notifications, nativeNotifications, theme, calls…
├── android/app/src/main/java/com/varta/chat/
│   ├── VartaNotificationService.kt  # Native Realtime WebSocket + native notifications
│   └── VartaNotifierModule.kt / VartaPrefs.kt
├── supabase/functions/
│   ├── livekit-token/               # Room-scoped WebRTC tokens
│   ├── send-message-push/           # Recipient-only Expo push (block-aware)
│   ├── admin-users/                 # Admin-only user management
│   ├── delete-account/              # Cascade account deletion
│   └── cleanup-cloudinary/          # Optional media cleanup
├── supabase_*.sql                   # Idempotent SQL migrations (run in order below)
├── app.json                         # Version, permissions, native config plugins
└── README.md
```

---

## 🚀 Quick start (local development)

```bash
cp .env.example .env
npm install
npx expo start -c
```

Fill `.env`:

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-or-publishable-key
EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME=your_cloud_name
EXPO_PUBLIC_CLOUDINARY_UPLOAD_PRESET=chat_unsigned
```

- Press **`a`** (Android), **`i`** (iOS simulator), **`w`** (web at `http://localhost:8081`), or scan with **Expo Go SDK 58**.
- `npm run typecheck` verifies TypeScript at any time.
- Chat works in Expo Go; **voice/video calling requires a standalone build** (LiveKit native WebRTC).

---

## ⚙️ Backend setup

### 1. SQL migrations — run in this order (Supabase SQL Editor, each is idempotent)

| # | File | What it creates |
| --- | --- | --- |
| 1 | [`supabase_setup.sql`](./supabase_setup.sql) | `profiles`, `messages`, auto-create profile trigger, base RLS, Realtime publication, 30-day `pg_cron` purge |
| 2 | [`supabase_features_migration.sql`](./supabase_features_migration.sql) | Reactions, delivery/read receipts, edits, `toggle_message_reaction` / `mark_messages_*` RPCs, sender UPDATE policy, `REPLICA IDENTITY FULL` |
| 3 | [`supabase_calls_migration.sql`](./supabase_calls_migration.sql) | `calls`, RLS, `transition_call` RPC, private `app_config`, 30-day call purge |
| 4 | [`supabase_privacy_notifications_migration.sql`](./supabase_privacy_notifications_migration.sql) | Avatar/email/blue-tick preferences, `profile_directory` view, `get_visible_avatars()`, `push_tokens`, `notify_new_message()` trigger |
| 5 | [`supabase_delivery_migration.sql`](./supabase_delivery_migration.sql) | `mark_all_messages_delivered()` (WhatsApp-style auto-delivery) |
| 6 | [`supabase_blocks_migration.sql`](./supabase_blocks_migration.sql) | `blocks`, `is_blocked_between()`, server-enforced message/call/avatar/delivery/notification block rules |
| 7 | [`supabase_admin_migration.sql`](./supabase_admin_migration.sql) | `app_admins`, `is_admin()`, `admin_audit_log` |
| 8 | [`supabase_last_seen_migration.sql`](./supabase_last_seen_migration.sql) | `profiles.last_seen_at`, `hide_last_seen`, `update_last_seen()` RPC, last-seen redaction in `profile_directory` |
| 9 | [`supabase_chat_requests_migration.sql`](./supabase_chat_requests_migration.sql) | `profiles.invite_code`, `chat_requests` (one text-only intro), `can_chat_between()` RLS enforcement for messages/calls/LiveKit tokens, blocked-request cleanup, `chat_request` push trigger |
| — | [`supabase_optional_cloudinary_cleanup.sql`](./supabase_optional_cloudinary_cleanup.sql) | *Optional:* replace row-only purge with Cloudinary asset cleanup via `pg_cron` + `pg_net` |

### 2. Edge Functions

```bash
npx supabase functions deploy livekit-token                        # JWT verification ON
npx supabase functions deploy admin-users                          # JWT verification ON
npx supabase functions deploy delete-account                       # JWT verification ON
npx supabase functions deploy send-message-push --no-verify-jwt    # authenticates via PUSH_FUNCTION_SECRET
```

| Function | Purpose |
| --- | --- |
| `livekit-token` | Verifies caller belongs to a call, signs a 2-hour room-scoped LiveKit token |
| `send-message-push` | Sends Expo push to **receiver only**, skips blocked pairs and disabled notifications |
| `admin-users` | Admin-gated `list`, `delete`, `ban`, `unban`, `send-reset`, `set-admin` + audit log |
| `delete-account` | Permanently deletes the signed-in auth user (cascades all data) |
| `cleanup-cloudinary` | *Optional:* deletes Cloudinary assets of 30-day-old messages |

### 3. Services & secrets

- **Supabase Auth → Providers → Email:** enable email provider. Turn **Confirm email** off for development, or configure **custom SMTP** (Resend / Brevo / Mailgun) for production. For password reset, set **Authentication → Email Templates → Reset Password** to print the 6-digit `{{ .Token }}` code (no redirect URLs or deep links needed).
- **Cloudinary:** create an **Unsigned** upload preset (e.g. `chat_unsigned`) with allowed formats `jpg,jpeg,png,webp,gif,mp4,mov,m4v,webm`, `disallow_public_id` enabled, incoming transformations (`c_limit,w_1080,q_auto:good` / `c_limit,w_1280,q_auto:eco`), and `max_file_size = 50000000`. No API secret goes in the app.
- **LiveKit Cloud:** `npx supabase secrets set LIVEKIT_URL=wss://<project>.livekit.cloud LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=...` (or store in the service-role-only `public.app_config`).
- **Push notifications (optional):** enable `pg_cron`, `pg_net` and `vault`; store `SUPABASE_URL` and `PUSH_FUNCTION_SECRET` in Vault and set the same secret on `send-message-push`. On Android the native foreground service works **without** any of this.
- **First admin:** `insert into public.app_admins (user_id) select id from auth.users where email = 'you@example.com' on conflict (user_id) do nothing;`

---

## 📦 Build & install the release APK

```bash
cd android
JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 ANDROID_HOME=$HOME/Android/Sdk ./gradlew :app:assembleRelease
# -> android/app/build/outputs/apk/release/app-release.apk
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

Bump `"version"` in `app.json`, `"versionCode"` in `app.json` **and** `android/app/build.gradle` together for each release.

---

## 🔐 Security model

- **RLS is the access-control layer.** The `EXPO_PUBLIC_SUPABASE_ANON_KEY` is public by design; without a valid user JWT no rows are readable or writable.
- Messages can only be read by their participants (and never while blocked), inserted only as yourself (and never while blocked), and updated only by the sender within guarded columns. Reactions and receipts go through `SECURITY DEFINER` RPCs with `SET search_path = public, pg_temp`.
- Blocking is enforced by the `messages` / `calls` RLS policies, receipt RPCs, `profile_directory` view, `get_visible_avatars()`, push trigger, Edge Function, and native notification service — not just hidden UI. Blocking also wipes pending request history between the pair so unblocking requires a fresh request.
- `app_admins` has RLS with no client policies/grants; `is_admin()` checks `auth.uid()`; all admin writes go through the `admin-users` Edge Function and write to `admin_audit_log`.
- Cloudinary API keys/secrets, LiveKit secrets, and `PUSH_FUNCTION_SECRET` live only in Edge Function secrets or Vault — never in the app bundle.
- Password reset never reveals whether an email exists, uses single-use OTPs, and revokes all sessions globally on success.
- Messages and calls older than 30 days are purged daily (rows only unless the optional Cloudinary cleanup is configured).

---

## 🩺 Troubleshooting

| Symptom | Fix |
| --- | --- |
| "Missing Supabase configuration" | Fill `.env`, then `npx expo start -c` (env vars are inlined at bundle time). |
| Signup shows "Confirm your email" | Confirm via email (custom SMTP recommended) or disable **Confirm email** for development. |
| Privacy / block / notification setting unavailable | Run the matching `supabase_*.sql` migration in order. |
| Reactions, ticks, edits or typing don't sync | Ensure `public.messages` is in `supabase_realtime` and `relreplident = 'f'` (from the features migration). |
| Blocked user still sees photos / messages | Run `supabase_blocks_migration.sql` and redeploy `send-message-push`. |
| No native notification on Android | Grant `POST_NOTIFICATIONS`, keep the foreground service enabled in Settings → Notifications, and check the recipient isn't blocked. |
| "WebRTC native module not found" / call says "not configured" | Calling needs a standalone APK (not Expo Go) plus LiveKit secrets. |
| "Admin panel" missing / 403 | Run `supabase_admin_migration.sql`, deploy `admin-users`, and add your user to `public.app_admins`. |
| Deleted or banned account still appears signed in | The app checks `auth.getUser()` against Supabase Auth on launch, token refresh, foreground, and every 45 s, then clears the stale local session and returns to Login. |
| Cloudinary "Upload preset not found" | Check cloud name + preset name in `.env`, verify the preset is **Unsigned**, restart Expo with `-c`. |
| Old cached images fail to load | Startup cleanup expires cache files after 14 days; bubbles retry automatically. |

---

<div align="center">

**Varta** · Built with Expo, Supabase, LiveKit & Cloudinary · [**Latest release v1.3.5**](https://github.com/amiitdev/varta/releases/latest)

</div>
