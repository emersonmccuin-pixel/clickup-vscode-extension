import * as vscode from 'vscode';
import { ClickUpApi } from './clickupApi';
import { ClickUpTask, WorkspaceMapping } from './types';

export class BoardViewPanel {
  public static currentPanel: BoardViewPanel | undefined;
  private readonly _panel: vscode.WebviewPanel;
  private _api: ClickUpApi;
  private _mapping: WorkspaceMapping;
  private _disposables: vscode.Disposable[] = [];
  private _onTaskUpdated: (() => void) | undefined;

  private constructor(panel: vscode.WebviewPanel, api: ClickUpApi, mapping: WorkspaceMapping) {
    this._panel = panel;
    this._api = api;
    this._mapping = mapping;

    this._loadAndRender();

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    this._panel.webview.onDidReceiveMessage(
      async (message) => {
        switch (message.command) {
          case 'updateStatus':
            await this._updateTaskStatus(message.taskId, message.status);
            break;
          case 'refresh':
            await this._loadAndRender();
            break;
          case 'openTask':
            vscode.commands.executeCommand('clickup.showTaskDetail', { taskId: message.taskId });
            break;
        }
      },
      null,
      this._disposables
    );
  }

  public static createOrShow(api: ClickUpApi, mapping: WorkspaceMapping, onTaskUpdated?: () => void) {
    const column = vscode.ViewColumn.One;

    if (BoardViewPanel.currentPanel) {
      BoardViewPanel.currentPanel._api = api;
      BoardViewPanel.currentPanel._mapping = mapping;
      BoardViewPanel.currentPanel._onTaskUpdated = onTaskUpdated;
      BoardViewPanel.currentPanel._loadAndRender();
      BoardViewPanel.currentPanel._panel.reveal(column);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'clickupBoardView',
      'ClickUp Board',
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    BoardViewPanel.currentPanel = new BoardViewPanel(panel, api, mapping);
    BoardViewPanel.currentPanel._onTaskUpdated = onTaskUpdated;
  }

  private async _loadAndRender() {
    try {
      let tasks: ClickUpTask[] = [];

      if (this._mapping.listId) {
        tasks = await this._api.getTasksInList(this._mapping.listId);
      } else if (this._mapping.spaceId) {
        tasks = await this._api.getTasksInSpace(this._mapping.spaceId);
      }

      // Get statuses from space if available
      // Reverse order so "in progress" appears at left, backlog items at right
      let statuses: string[] = [];
      if (this._mapping.spaceId) {
        try {
          const space = await this._api.getSpace(this._mapping.spaceId);
          // Filter out closed statuses and reverse order
          statuses = space.statuses
            .filter(s => s.type !== 'closed')
            .map(s => s.status)
            .reverse();
        } catch {
          // Fallback to extracting from tasks (already excludes closed since we fetch open tasks)
          statuses = [...new Set(tasks.map(t => t.status.status))].reverse();
        }
      } else {
        statuses = [...new Set(tasks.map(t => t.status.status))].reverse();
      }

      this._panel.webview.html = this._getHtmlContent(tasks, statuses);
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to load board: ${error.message}`);
    }
  }

  private async _updateTaskStatus(taskId: string, status: string) {
    try {
      await this._api.updateTaskStatus(taskId, status);
      if (this._onTaskUpdated) {
        this._onTaskUpdated();
      }
      await this._loadAndRender();
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to update task: ${error.message}`);
    }
  }

  private _getHtmlContent(tasks: ClickUpTask[], statuses: string[]): string {
    const escapeHtml = (str: string) => {
      return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    };

    // Group tasks by status
    const tasksByStatus = new Map<string, ClickUpTask[]>();
    for (const status of statuses) {
      tasksByStatus.set(status, []);
    }
    for (const task of tasks) {
      if (!task.parent) { // Only root tasks
        const statusTasks = tasksByStatus.get(task.status.status) || [];
        statusTasks.push(task);
        tasksByStatus.set(task.status.status, statusTasks);
      }
    }

    const columnsHtml = statuses.map(status => {
      const statusTasks = tasksByStatus.get(status) || [];
      const tasksHtml = statusTasks.map(task => `
        <div class="task-card" draggable="true" data-task-id="${task.id}" ondragstart="dragStart(event)" ondblclick="openTask('${task.id}')">
          <div class="task-name">${escapeHtml(task.name)}</div>
          ${task.priority ? `<span class="priority priority-${task.priority.priority.toLowerCase()}">${task.priority.priority}</span>` : ''}
          ${task.assignees.length > 0 ? `<div class="assignees">${task.assignees.map(a => a.initials || a.username[0]).join(', ')}</div>` : ''}
          ${task.due_date ? `<div class="due-date">${new Date(parseInt(task.due_date)).toLocaleDateString()}</div>` : ''}
          ${task.subtasks && task.subtasks.length > 0 ? `<div class="subtask-count">${task.subtasks.length} subtasks</div>` : ''}
        </div>
      `).join('');

      return `
        <div class="column" data-status="${escapeHtml(status)}" ondragover="allowDrop(event)" ondrop="drop(event)">
          <div class="column-header">
            <span class="column-title">${escapeHtml(status)}</span>
            <span class="column-count">${statusTasks.length}</span>
          </div>
          <div class="column-tasks">
            ${tasksHtml || '<div class="empty-column">No tasks</div>'}
          </div>
        </div>
      `;
    }).join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ClickUp Board</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background-color: var(--vscode-editor-background);
      margin: 0;
      padding: 16px;
      overflow-x: auto;
    }
    .board-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .board-title {
      font-size: 1.3em;
      font-weight: 600;
    }
    .refresh-btn {
      padding: 6px 12px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none;
      border-radius: 4px;
      cursor: pointer;
    }
    .refresh-btn:hover {
      background: var(--vscode-button-hoverBackground);
    }
    .board {
      display: flex;
      gap: 16px;
      min-height: calc(100vh - 100px);
    }
    .column {
      flex: 0 0 280px;
      background: var(--vscode-sideBar-background);
      border-radius: 8px;
      padding: 12px;
      display: flex;
      flex-direction: column;
    }
    .column-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
      padding-bottom: 8px;
      border-bottom: 2px solid var(--vscode-panel-border);
    }
    .column-title {
      font-weight: 600;
      text-transform: uppercase;
      font-size: 0.85em;
    }
    .column-count {
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      padding: 2px 8px;
      border-radius: 10px;
      font-size: 0.8em;
    }
    .column-tasks {
      flex: 1;
      overflow-y: auto;
    }
    .task-card {
      background: var(--vscode-editor-background);
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      padding: 12px;
      margin-bottom: 8px;
      cursor: grab;
      transition: transform 0.1s, box-shadow 0.1s;
    }
    .task-card:hover {
      border-color: var(--vscode-focusBorder);
      box-shadow: 0 2px 8px rgba(0,0,0,0.15);
    }
    .task-card.dragging {
      opacity: 0.5;
      transform: rotate(3deg);
    }
    .column.drag-over {
      background: var(--vscode-list-hoverBackground);
    }
    .task-name {
      font-weight: 500;
      margin-bottom: 8px;
      word-break: break-word;
    }
    .priority {
      display: inline-block;
      padding: 2px 6px;
      border-radius: 3px;
      font-size: 0.75em;
      margin-right: 6px;
    }
    .priority-urgent { background: #dc3545; color: white; }
    .priority-high { background: #fd7e14; color: white; }
    .priority-normal { background: #0d6efd; color: white; }
    .priority-low { background: #6c757d; color: white; }
    .assignees, .due-date, .subtask-count {
      font-size: 0.8em;
      color: var(--vscode-descriptionForeground);
      margin-top: 6px;
    }
    .due-date { color: var(--vscode-charts-orange); }
    .empty-column {
      color: var(--vscode-descriptionForeground);
      text-align: center;
      padding: 20px;
      font-style: italic;
    }
  </style>
</head>
<body>
  <div class="board-header">
    <span class="board-title">Board View</span>
    <button class="refresh-btn" onclick="refresh()">Refresh</button>
  </div>
  <div class="board">
    ${columnsHtml}
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    let draggedTaskId = null;

    function dragStart(e) {
      draggedTaskId = e.target.dataset.taskId;
      e.target.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    }

    function allowDrop(e) {
      e.preventDefault();
      e.currentTarget.classList.add('drag-over');
    }

    function drop(e) {
      e.preventDefault();
      e.currentTarget.classList.remove('drag-over');
      const status = e.currentTarget.dataset.status;

      if (draggedTaskId && status) {
        vscode.postMessage({
          command: 'updateStatus',
          taskId: draggedTaskId,
          status: status
        });
      }
      draggedTaskId = null;

      // Remove dragging class from all cards
      document.querySelectorAll('.task-card').forEach(card => {
        card.classList.remove('dragging');
      });
    }

    function refresh() {
      vscode.postMessage({ command: 'refresh' });
    }

    function openTask(taskId) {
      vscode.postMessage({ command: 'openTask', taskId: taskId });
    }

    // Remove drag-over class when leaving column
    document.querySelectorAll('.column').forEach(col => {
      col.addEventListener('dragleave', () => {
        col.classList.remove('drag-over');
      });
    });
  </script>
</body>
</html>`;
  }

  public dispose() {
    BoardViewPanel.currentPanel = undefined;
    this._panel.dispose();
    while (this._disposables.length) {
      const disposable = this._disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
