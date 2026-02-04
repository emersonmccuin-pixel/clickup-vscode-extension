# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build Commands

```bash
npm install          # Install dependencies
npm run compile      # Compile TypeScript to out/
npm run watch        # Watch mode compilation
npm run lint         # ESLint on src/**/*.ts
```

**Testing:** Press F5 in VS Code to launch Extension Development Host.

## Architecture

VS Code extension that connects workspaces to ClickUp projects via the ClickUp API v2.

### Core Components

- **extension.ts** - Entry point. Registers all commands, initializes API client, loads workspace config from `.vscode/clickup.json`, sets up tree view with drag-and-drop.

- **clickupApi.ts** - Axios-based REST client (`https://api.clickup.com/api/v2`). Handles Teams → Spaces → Lists → Tasks hierarchy. Token passed via `Authorization` header.

- **taskTreeProvider.ts** - Implements `TreeDataProvider` + `TreeDragAndDropController`. Fetches tasks based on mapping level (team/space/list), groups by status, manages "Top Priority" section via drag-and-drop.

- **taskDetailPanel.ts** - Webview panel for task editing. Uses VS Code theming CSS variables. Communicates with extension via `postMessage`.

- **types.ts** - TypeScript interfaces for ClickUp entities (Task, List, Space, Team, WorkspaceMapping).

### Data Flow

1. User links workspace → extension prompts Team → Space → List selection
2. Mapping saved to `.vscode/clickup.json` (includes `topPriorityTaskIds`)
3. On folder open, extension loads config, fetches statuses (from Space/List), then fetches tasks
4. Tasks displayed in sidebar tree view, grouped by status with collapsible sections
5. All statuses from the workflow are shown (including empty ones) as drag-drop targets

### Status Management

- Statuses are fetched from the Space or List (if it overrides statuses via `override_statuses: true`)
- All open statuses are displayed as sections, even if empty
- Drag-and-drop a task to a status section to change its status (calls `PUT /task/{id}` with new status)
- Closed statuses are hidden since the view shows open tasks only

### Configuration

- **API Token**: Stored in VS Code settings (`clickup.apiToken`), global scope
- **Workspace Mapping**: Per-project in `.vscode/clickup.json`:
  ```json
  {
    "teamId": "...",
    "spaceId": "...",
    "listId": "...",
    "topPriorityTaskIds": ["task1", "task2"]
  }
  ```

### Commands (package.json contributes)

- `clickup.setApiToken` - Store API token
- `clickup.linkWorkspace` - Interactive Team → Space → List picker
- `clickup.refresh` - Reload tasks
- `clickup.createTask` - Create task (requires list context)
- `clickup.deleteTask` / `clickup.completeTask` - Task actions (multi-select supported)
- `clickup.addToTopPriority` / `clickup.removeFromTopPriority` - Context menu actions
- `clickup.showTaskDetail` - Opens webview panel (triggered by clicking task)
- `clickup.startTimer` / `clickup.stopTimer` - Time tracking (status bar shows running timer)
- `clickup.logTime` - Manual time entry with duration parsing

### Time Tracking

Uses ClickUp Time Tracking 2.0 API:
- **Start timer**: `POST /team/{team_id}/time_entries/start` with `{ tid: taskId }`
- **Stop timer**: `POST /team/{team_id}/time_entries/stop`
- **Log time**: `POST /task/{task_id}/time` with `{ time, start, end }`

**Important**: Timer uses the task's actual `team_id` (fetched via `getTask`), not the workspace mapping's team ID. This is required for multi-workspace support where tasks may belong to different ClickUp workspaces than the linked project.

### Tree View Context Values

Used for conditional menu display:
- `task` - Regular task item
- `topPriorityTask` - Task in top priority section
- `topPrioritySection` / `statusSection` - Section headers
