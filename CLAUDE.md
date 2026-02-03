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
3. On folder open, extension loads config and fetches tasks at appropriate level
4. Tasks displayed in sidebar tree view, grouped by status with collapsible sections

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

### Tree View Context Values

Used for conditional menu display:
- `task` - Regular task item
- `topPriorityTask` - Task in top priority section
- `topPrioritySection` / `statusSection` - Section headers
