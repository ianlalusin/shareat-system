# Meta Messenger setup (T-654) — for Ian

What this does: customers who message the Shareat Lipa (or Malvar) Facebook page show up in the ERP under **Inbox**. The AI suggests a reply; a person edits it and presses **Send**. Nothing is ever sent by itself.

**One rule above all:** every secret below (page token, app secret, verify token) is pasted **only into Settings > Inbox pages on erp2**. Never into a chat, an email, a file in the repo, or `.env`. The ERP encrypts them the moment you save and never shows them again.

Before you start: the server needs `AI_KEYS_MASTER_KEY` set (the same key the AI hub uses) — Settings > Inbox pages shows a yellow banner if it is missing. And the AI hub (Settings > AI hub) must have a model switched on, or the inbox works but suggests no drafts.

## 1. Create the Meta developer app (once, for the whole company)

1. Go to <https://developers.facebook.com/apps> and sign in with the Facebook account that is an **admin of the Shareat pages**.
2. **Create app** → use case **Other** → app type **Business** → name it "Shareat Inbox" → Create.
3. In the app's left menu open **App settings > Basic**. Note the **App secret** (press **Show**). You will paste it into the ERP in step 5. Do not share it.
4. You do **not** need App Review: an app that only talks to pages **you own** works in development mode with you as admin of the app and the pages.

## 2. Add Messenger and get the Lipa page token

1. In the app dashboard press **Add product** → **Messenger** → **Set up**.
2. Under **Messenger > API setup > Generate access tokens** press **Connect** and choose the **Shareat Lipa** page (it asks for permission to manage and access the page's messages: allow).
3. Press **Generate token** next to the page. This is the **page token**. Copy it for step 5.
4. Note the **Page ID** shown there (digits only), for step 5. (Repeat for Malvar when you are ready; each page is connected separately.)

## 3. Make up a verify token

Make up any word-salad of 8 to 100 letters, digits, dot, dash or underscore, for example `shareat-lipa-7f3k-2026`. It is your own secret handshake with Meta. You will paste the **same** one into the ERP (step 5) and into Meta (step 6).

## 4. Find the webhook address

In the ERP open **Settings > Inbox pages**. The top box **Webhook address** shows the address to give Meta (it ends in `/api/meta/webhook`).

## 5. Connect the page in the ERP

On **Settings > Inbox pages**, under **Connect a page**:

| Box | What to put |
|---|---|
| Store this page answers for | Lipa (or Malvar) |
| Page name | "Shareat Lipa" (only for the screen) |
| Facebook page id | the digits from step 2 |
| Page token | the token from step 2 |
| App secret | the secret from step 1 |
| Verify token | the one you made up in step 3 |

Press **Connect page**. The secrets disappear into encrypted storage; the page card shows "Page token: set ✓" and so on. To change one later press **Edit** on the card and type the new value; a box left empty keeps what is saved.

## 6. Subscribe the webhook in Meta

1. In the Meta app go to **Messenger > API setup > Configure webhooks**.
2. **Callback URL**: the address from step 4. **Verify token**: the one from step 3. Press **Verify and save**. (Meta calls the ERP; it must say verified. If it does not, the page is not connected yet or the verify token differs by even one character.)
3. Under **Webhook fields** for the page press **Subscribe** to **`messages`** (that is the only field needed).
4. Make sure the page itself is **subscribed to the app** (Messenger > API setup > "Add subscriptions" next to the page; tick `messages`).

## 7. Try it

From a personal Facebook account that is **not** an admin of the page, send the page a message. Within a few seconds it appears under **Inbox**, with an AI draft if the AI hub is on. Edit if needed and press **Send**. The customer sees the reply as the page.

## Good to know

- **24-hour rule.** Facebook lets the page reply only within 24 hours of the customer's last message. The inbox shows "Reply within 3h 12m" and "Window closed"; Send is off once it closes. A new message from the customer reopens the window.
- **Pause.** Settings > Inbox pages > **Pause** makes the ERP ignore new messages from that page (nothing is stored, drafted or sent) until you **Resume**.
- **Keeping messages.** Customer messages are kept 180 days by default (Business rules > Customer messages). **Purge old messages now** on the same page deletes the older ones. ⚠️ The house has no scheduled or maintenance runner (the server's only start-up hook installs the file store), so nothing purges on its own: someone presses the button. A scheduled purge belongs with whatever runner is built first.
- **Not covered yet:** comments on posts, Instagram, Google, Grab/Foodpanda, automatic sending, taking orders or payments in chat, and any stock figure. The AI only knows the store's name, address, phone and today's menu with prices.
- **If a token stops working** (Facebook shows an error under the reply box), generate a new page token (step 2) and paste it with **Edit**.
- **Rotating the app secret** in Meta: paste the new one with **Edit** at the same moment, or deliveries from Meta will be refused until you do.
