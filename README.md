# Fernway Support

A support desk with an AI assistant. The chat widget answers from the help center, lets verified customers fix their own orders, and hands over to a person when it should. The team works the rest from one inbox.

**[Live demo](https://sibrahimpa1.github.io/ai-support-chatbot/)**

![Overview with chats per day, a spike to answer and what needs a person](docs/screenshots/overview.png)

FastAPI, React and Claude. Without an API key it runs offline and quotes the help center directly.

## Run it

Needs Python 3.11+ with [uv](https://docs.astral.sh/uv/) and Node 20+.

```bash
make install
make dev
```

- http://localhost:5173 is the demo store with the widget
- http://localhost:5173/dashboard is the workspace, with one-click sign-in as different agents
- http://localhost:8000/docs is the API

Or `docker compose up --build`, then http://localhost:8000. The database fills itself with sample history. Delete `backend/data/support.db` to start over.

To try a self-service action, write "cancel my order" in the widget and use `FW-10235` with `sam@example.com`.

For answers written by Claude, copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`.

## What it does

**Order actions behind an identity check.** Customers confirm themselves with a one-time code, then cancel an order, change its address or ask for a refund. A policy decides each request: small refunds go through, larger ones wait for a person, and the rest are refused with the rule that stopped them. Leads set the limits. Nobody approves their own request, and the same item or double charge cannot be refunded twice.

![Agent inbox with a refund waiting for approval](docs/screenshots/inbox.png)

![Cancelling an order from the chat](docs/screenshots/storefront.png)

**Routing by skill, load and reply time.** A ticket goes to the least busy person who knows the topic, and the ticket shows why. Reply targets count opening hours and holidays only. Agents see when someone else is reading or typing, and a reply written against an outdated conversation is stopped before it is sent.

**Promises are kept.** When an agent writes "I'll get back to you tomorrow by 3 pm", the time is read from the sentence and shown before sending, with a warning if the shop is closed then. The ticket stays in the queue with that deadline, the customer sees it in the chat, and the report shows how many promises were kept on time. The next reply keeps the promise, unless it follows within ten minutes or the agent says otherwise.

![The promised time, read from a reply before it is sent](docs/screenshots/promise.png)

**Incidents.** When far more customers than usual report the same thing, the lead gets one suggestion with all of their chats. One decision answers everyone, new customers with that problem get the holding reply, and resolving it writes to all of them again.

![A spike of failed payments](docs/screenshots/incident.png)

**Help center that learns from the inbox.** Questions the bot could not answer are grouped and ranked by how many chats they cost. The draft starts from what your agents already replied, without personal data. Before publishing, every known question is asked again, and an article that would take over someone else's answer is blocked.

![An article blocked because it breaks another answer](docs/screenshots/article-check.png)

## How it works

```mermaid
flowchart LR
    W[Chat widget] --> E[Engine]
    E --> N[Intent and signals]
    N --> I{Known incident?}
    I -- yes --> H[Holding reply]
    I -- no --> R[Article search]
    R --> L[Claude or offline provider]
    L --> X{Escalation policy}
    X -- answer --> W
    X -- hand over --> Q[Router] --> A[Agent inbox]
    W -- verified action --> P{Order policy}
    P -- needs approval --> Q
    A -- replies --> K[Gaps and drafts] -- checked --> R
```

- **The model writes, code decides.** Claude returns an answer and its confidence as structured output. Whether to escalate, refund, route or publish is ordinary code with tests: [`policy.py`](backend/app/policy.py), [`routing.py`](backend/app/routing.py), [`incidents.py`](backend/app/incidents.py), [`promises.py`](backend/app/promises.py), [`knowledge.py`](backend/app/knowledge.py).
- **Spikes are measured against history.** Recent questions are clustered by meaning, and a group counts as an incident only if a Poisson model of the last two weeks makes it very unlikely to be chance.
- **Local embeddings.** `bge-small-en-v1.5` runs on the CPU for intents, search and clustering. If it cannot load, keyword methods take over.
- **SQLite with explicit transactions.** Every check and the write that depends on it happen together, and tickets, orders and articles carry versions, so two people cannot overwrite each other.

### Answer quality

Measured on held-out messages, and CI fails if it drops. Full report: [`results.md`](backend/eval/results.md).

| | Rules and keywords | This pipeline |
| --- | ---: | ---: |
| Intent accuracy | 53.8% | 93.8% |
| Right article in the top three | 69.6% | 88.0% |
| Handing over, precision | 47.3% | 76.5% |
| Handing over, recall | 89.7% | 100% |

### Live demo

`make demo` builds the static version into `frontend/demo-dist`. It has no server: the rules in [`backend/app`](backend/app) also exist in TypeScript, in [`frontend/demo/server`](frontend/demo/server), and run in the page on the same articles, orders and thresholds. It uses the keyword methods, because the embedding model is too large to download for a demo. The build records replies of the real API and stops if the TypeScript version answers any of them differently.

`make test` runs the tests, `make eval` the measurement, `make tune` the threshold search on the separate dev set.

## Security

- Staff sign in with a session cookie (HttpOnly, SameSite=Strict), scrypt password hashes and throttled attempts. Writes check the request's origin.
- A chat opens only with the secret token its browser received.
- An order number alone reveals the order's status and nothing else.
- Verification codes expire, allow few attempts and give the same response whether or not the details match.
- Customer text is escaped before it reaches the model, and only sources it was given count as citations.
- Rate limits, a request size limit and a strict CSP. Only the widget can be framed, by the sites in `WIDGET_ORIGINS`.
- The container runs without root on a read-only filesystem.

`DEMO_MODE=true`, set by `make dev` and `docker-compose.yml`, adds sample staff and shows one-time codes on screen. For a real deployment set `DEMO_MODE=false`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `SECURE_COOKIES=true`.

## Use your own content

- Help center: Markdown files in [`backend/data/knowledge_base/`](backend/data/knowledge_base/), one article per `##` heading. Later edits happen in the app.
- Orders: replace `OrderBook` in [`orders.py`](backend/app/orders.py).
- Website: `<script src="https://YOUR-HOST/embed.js" defer></script>`

## Limits

- Orders, payments and email are simulated. Codes and confirmations go to an outbox table, not to a mail server.
- One process and one SQLite file. The widget and inbox poll instead of using a socket.
- The assistant hands over more often than it has to. "How do I get my money back?" is answered and still opens a ticket.
- Promises are found with fixed patterns in English sentences such as "we'll call you on Friday". Unusual wording is missed, and a time counts as the shop's local time.
- Someone who knows both an order number and its email address can use up the five codes an order gets per hour.
- English only. The classifier is trained on a small set written for this store.
- The intent model does not learn from new articles. Only the search does.

Fernway Outdoor and everyone in the sample data are fictional. [MIT](LICENSE), by [Senka Ibrahimpašić](https://github.com/sibrahimpa1).
