# ClickUp Workspace Extension

Connect VS Code workspaces to ClickUp projects. When you open a folder, see only the relevant tasks.

## Features

- **Workspace-to-project mapping**: Link any VS Code folder to a ClickUp workspace, space, or list
- **Sidebar task view**: See all open tasks for the linked project
- **Tasks grouped by status**: Organized view of what's in progress, to do, etc.
- **Click to open**: Click any task to open it in ClickUp

## Setup

1. Get your ClickUp Personal API Token:
   - ClickUp → Settings → Apps → Generate API Token
   - Token starts with `pk_`

2. Set the token in VS Code:
   - Command Palette → "Set ClickUp API Token"
   - Or: Settings → Extensions → ClickUp → API Token

3. Link your workspace:
   - Command Palette → "Link Workspace to ClickUp"
   - Select your Workspace → Space → List

## How It Works

When you link a workspace, the extension creates `.vscode/clickup.json` in your project:

```json
{
  "teamId": "123",
  "teamName": "My Workspace",
  "spaceId": "456",
  "spaceName": "Development",
  "listId": "789",
  "listName": "Sprint Tasks"
}
```

When you open that folder, the extension automatically loads tasks from the linked location.

## Development

```bash
npm install
npm run compile
```

Press F5 to launch Extension Development Host.

## Commands

- `ClickUp: Refresh Tasks` - Refresh the task list
- `ClickUp: Link Workspace to ClickUp` - Link current folder to a ClickUp location
- `ClickUp: Set API Token` - Set your Personal API Token
