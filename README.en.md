# DingTalk scheduled images (dsh-dingtalk-scheduler)

Sends the image you pick into a DingTalk conversation, at the exact time you set.

## Install (for other users)

Clone and add as a local bundle:

```powershell
git clone https://github.com/wanhelei1/dsh-dingtalk-scheduler.git
```

Then in DSH: **Plugins → Add plugin → choose local directory**, and select the cloned `dsh-dingtalk-scheduler` folder. After installation, find "DingTalk scheduled images" in your plugin list and open its detail page.

Prerequisite: install [dws](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli) and run `dws auth login` once, then reopen DSH (see Prerequisites below).

## What it solves

- **Error-free conversation targeting**: the panel and the agent tool both resolve targets from your real DingTalk chat list (`dws chat +conversation-list`), validated on create and re-verified right before sending.
- **On-time delivery**: tasks are durable; a precise timer in the DSH Host fires at the send time. Tasks missed across a DSH restart are delivered within a grace window (default 5 minutes); older ones are marked failed instead of firing late.
- **Image fidelity**: the original file is uploaded through dws' native flow and posted as one rich-text message.

## Prerequisites (once)

1. Install dws (the official open-source DingTalk CLI) — see https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli
2. `dws auth login` once in a terminal (browser authorization; tokens refresh afterwards)
3. Reopen DSH so the plugin process can see `dws` on PATH.

## Usage

### Web panel

Plugins → Installed → this bundle's detail page: load conversations, search and pick one, choose an image, set the local send time, create. The task list shows live countdowns, receipts, failures (retry in one click), and delete.

### In chat

Just tell DSH, e.g. "send C:\photos\banner.png to the Marketing group tomorrow at 9". The `dingtalk_scheduler` tool lists conversations, resolves the name, and only creates the task on a unique match.

## Configuration

Optional row config: `dwsCommand`, `dataDir`, `leadMs`, `graceMs` (see README.zh / locale).

## Known limits

- One image per task, ≤20MB.
- The machine must stay on with DSH running — the scheduler lives in the DSH Host process, not in a cloud service.
- Organizations must enable CLI access for `dws auth login` (guided during login).

## License

MIT
