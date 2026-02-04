# ClickUp Workspace Extension

Connect VS Code workspaces to ClickUp projects. View, manage, and track time on tasks without leaving your editor.

## Features

### Task Management
- **Workspace linking**: Connect any VS Code folder to a ClickUp workspace, space, or list
- **Sidebar task view**: Tasks grouped by status with collapsible sections
- **Top Priority section**: Drag tasks to prioritize; persists per-project
- **Board view**: Kanban-style view for visual task management
- **Task details**: Click any task to view/edit in a webview panel
- **Create, complete, delete tasks**: Full CRUD from VS Code

### Time Tracking
- **Start/Stop Timer**: Right-click a task → "Start Timer"
  - Timer shows in status bar with elapsed time
  - Click status bar to stop
  - Works across multiple ClickUp workspaces
- **Log Time Manually**: Right-click → "Log Time" (e.g., "1h 30m", "45m")
- Time entries sync to ClickUp immediately

### Integrations
- **Jira linking**: Link tasks to Jira tickets via custom field

## Setup

1. **Get your ClickUp Personal API Token:**
   - ClickUp → Settings → Apps → Generate API Token
   - Token starts with `pk_`

2. **Set the token in VS Code:**
   - Command Palette (Ctrl+Shift+P) → "ClickUp: Set API Token"

3. **Link your workspace:**
   - In the ClickUp Projects panel, browse to your workspace/space/list
   - Click the link icon to connect it to the current VS Code folder

## Usage

### Starting a Timer
1. In the ClickUp Tasks panel, right-click a task
2. Select "Start Timer"
3. Timer appears in status bar: `🕐 Task Name - 5m 30s`
4. Click the status bar item to stop (time is logged to ClickUp)

### Top Priority
- Drag tasks into the "Top Priority" section to pin them at the top
- Priority order persists in `.vscode/clickup.json`

### Board View
- Click the board icon in the ClickUp Tasks panel title bar
- Drag cards between columns to change status

## Configuration

When you link a workspace, the extension creates `.vscode/clickup.json`:

```json
{
  "teamId": "123",
  "teamName": "My Workspace",
  "spaceId": "456",
  "spaceName": "Development",
  "listId": "789",
  "listName": "Sprint Tasks",
  "topPriorityTaskIds": ["task1", "task2"]
}
```

## Commands

| Command | Description |
|---------|-------------|
| `ClickUp: Set API Token` | Set your Personal API Token |
| `ClickUp: Refresh Tasks` | Refresh the task list |
| `ClickUp: Create Task` | Create a new task in the linked list |
| `ClickUp: Start Timer` | Start time tracking on selected task |
| `ClickUp: Stop Timer` | Stop the running timer |
| `ClickUp: Log Time` | Manually log time to a task |

## Development

```bash
npm install
npm run compile
npm run watch  # for continuous compilation
```

Press F5 to launch Extension Development Host.

### Packaging

```bash
npx @vscode/vsce package --allow-missing-repository
code --install-extension clickup-workspace-*.vsix --force
```

## Notes

- Timer works across multiple ClickUp workspaces (fetches correct team ID per task)
- API token is stored in VS Code settings (global scope)
- Workspace mappings are stored per-project in `.vscode/clickup.json`
