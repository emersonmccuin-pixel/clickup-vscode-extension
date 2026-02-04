import * as vscode from 'vscode';
import { ClickUpApi } from './clickupApi';
import { ClickUpTask } from './types';

export class TaskDetailPanel {
  public static currentPanel: TaskDetailPanel | undefined;
  private readonly _panel: vscode.WebviewPanel;
  private _task: ClickUpTask;
  private _api: ClickUpApi;
  private _spaceId?: string;
  private _statuses: string[] = [];
  private _disposables: vscode.Disposable[] = [];
  private _onTaskUpdated: (() => void) | undefined;

  private constructor(panel: vscode.WebviewPanel, task: ClickUpTask, api: ClickUpApi, spaceId?: string) {
    this._panel = panel;
    this._task = task;
    this._api = api;
    this._spaceId = spaceId;

    this._loadStatusesAndUpdate();

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    this._panel.webview.onDidReceiveMessage(
      async (message) => {
        switch (message.command) {
          case 'save':
            await this._saveTask(message.data);
            break;
          case 'openExternal':
            vscode.env.openExternal(vscode.Uri.parse(this._task.url));
            break;
          case 'openJira':
            await this._openJiraTicket();
            break;
          case 'openSubtask':
            await this._openSubtask(message.subtaskId);
            break;
          case 'createSubtask':
            await this._createSubtask(message.name);
            break;
        }
      },
      null,
      this._disposables
    );
  }

  public static createOrShow(task: ClickUpTask, api: ClickUpApi, onTaskUpdated?: () => void, spaceId?: string) {
    const column = vscode.ViewColumn.Active;

    if (TaskDetailPanel.currentPanel) {
      TaskDetailPanel.currentPanel._task = task;
      TaskDetailPanel.currentPanel._spaceId = spaceId;
      TaskDetailPanel.currentPanel._onTaskUpdated = onTaskUpdated;
      TaskDetailPanel.currentPanel._loadStatusesAndUpdate();
      TaskDetailPanel.currentPanel._panel.reveal(column);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'clickupTaskDetail',
      `Task: ${task.name}`,
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    TaskDetailPanel.currentPanel = new TaskDetailPanel(panel, task, api, spaceId);
    TaskDetailPanel.currentPanel._onTaskUpdated = onTaskUpdated;
  }

  private async _loadStatusesAndUpdate() {
    // Try to load statuses from space
    // Reverse order so "in progress" appears first in dropdown
    if (this._spaceId) {
      try {
        const space = await this._api.getSpace(this._spaceId);
        // Filter out closed statuses and reverse order
        this._statuses = space.statuses
          .filter(s => s.type !== 'closed')
          .map(s => s.status)
          .reverse();
      } catch {
        // Fallback to default statuses (already reversed)
        this._statuses = ['in progress', 'to do'];
      }
    } else {
      this._statuses = ['in progress', 'to do'];
    }

    // Ensure current task status is in the list
    const currentStatus = this._task.status?.status?.toLowerCase();
    if (currentStatus && !this._statuses.map(s => s.toLowerCase()).includes(currentStatus)) {
      this._statuses.unshift(this._task.status.status);
    }

    this._update();
  }

  private async _openJiraTicket() {
    if (!this._task.description) return;

    const jiraMatch = this._task.description.match(/JIRA:\s*([\w-]+)/i);
    if (jiraMatch) {
      const jiraUrl = `https://haasalert.atlassian.net/browse/${jiraMatch[1]}`;
      vscode.env.openExternal(vscode.Uri.parse(jiraUrl));
    }
  }

  private async _saveTask(data: { name: string; description: string; status: string }) {
    try {
      // Update task via API
      const response = await this._api.updateTask(this._task.id, {
        name: data.name,
        description: data.description,
        status: data.status
      });

      this._task = { ...this._task, ...response };
      this._panel.title = `Task: ${data.name}`;

      // Notify webview of success
      this._panel.webview.postMessage({ command: 'saved' });

      // Trigger refresh of task list
      if (this._onTaskUpdated) {
        this._onTaskUpdated();
      }

      vscode.window.showInformationMessage('Task saved!');
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to save: ${error.message}`);
      this._panel.webview.postMessage({ command: 'saveError', error: error.message });
    }
  }

  private async _openSubtask(subtaskId: string) {
    try {
      const subtask = await this._api.getTask(subtaskId);
      this._task = subtask;
      this._loadStatusesAndUpdate();
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to load subtask: ${error.message}`);
    }
  }

  private async _createSubtask(name: string) {
    try {
      const listId = this._task.list?.id;
      if (!listId) {
        throw new Error('Cannot determine list for subtask');
      }

      await this._api.createSubtask(listId, this._task.id, name);

      // Refresh task to get updated subtasks
      const updatedTask = await this._api.getTask(this._task.id);
      this._task = updatedTask;
      this._update();

      // Notify tree view to refresh
      if (this._onTaskUpdated) {
        this._onTaskUpdated();
      }

      this._panel.webview.postMessage({ command: 'subtaskCreated' });
      vscode.window.showInformationMessage(`Subtask created: ${name}`);
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to create subtask: ${error.message}`);
      this._panel.webview.postMessage({ command: 'subtaskError' });
    }
  }

  private _update() {
    this._panel.title = `Task: ${this._task.name}`;
    this._panel.webview.html = this._getHtmlContent();
  }

  private _getHtmlContent(): string {
    const task = this._task;
    const statusOptions = this._statuses.length > 0 ? this._statuses : ['to do', 'in progress', 'complete'];

    // Escape HTML
    const escapeHtml = (str: string) => {
      return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    };

    const currentStatus = task.status?.status || 'to do';
    const description = task.description || '';

    // Check for Jira link
    const jiraMatch = description.match(/JIRA:\s*([\w-]+)/i);
    const jiraTicket = jiraMatch ? jiraMatch[1] : null;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Task Details</title>
  <style>
    * {
      box-sizing: border-box;
    }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background-color: var(--vscode-editor-background);
      padding: 20px;
      margin: 0;
    }
    .form-group {
      margin-bottom: 16px;
    }
    label {
      display: block;
      margin-bottom: 6px;
      font-weight: 600;
      color: var(--vscode-foreground);
    }
    input[type="text"], textarea, select {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid var(--vscode-input-border);
      background-color: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border-radius: 4px;
      font-family: inherit;
      font-size: inherit;
    }
    input[type="text"]:focus, textarea:focus, select:focus {
      outline: none;
      border-color: var(--vscode-focusBorder);
    }
    textarea {
      min-height: 150px;
      resize: vertical;
    }
    .button-row {
      display: flex;
      gap: 10px;
      margin-top: 20px;
    }
    button {
      padding: 8px 16px;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-size: inherit;
    }
    button.primary {
      background-color: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    button.primary:hover {
      background-color: var(--vscode-button-hoverBackground);
    }
    button.secondary {
      background-color: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button.secondary:hover {
      background-color: var(--vscode-button-secondaryHoverBackground);
    }
    button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .meta-info {
      margin-bottom: 20px;
      padding: 12px;
      background-color: var(--vscode-textBlockQuote-background);
      border-radius: 4px;
      font-size: 0.9em;
    }
    .meta-info p {
      margin: 4px 0;
    }
    .meta-label {
      color: var(--vscode-descriptionForeground);
    }
    .status-indicator {
      display: inline-block;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      margin-right: 6px;
    }
    .saving-indicator {
      display: none;
      color: var(--vscode-descriptionForeground);
      margin-left: 10px;
    }
    .saving-indicator.active {
      display: inline;
    }
    h1 {
      margin-top: 0;
      font-size: 1.4em;
      border-bottom: 1px solid var(--vscode-panel-border);
      padding-bottom: 10px;
    }
    .subtasks-section {
      margin-bottom: 20px;
      padding: 12px;
      background-color: var(--vscode-textBlockQuote-background);
      border-radius: 4px;
    }
    .subtasks-section h3 {
      margin: 0 0 10px 0;
      font-size: 1em;
      color: var(--vscode-foreground);
    }
    .subtask-list {
      margin-bottom: 12px;
    }
    .subtask-item {
      display: flex;
      align-items: center;
      padding: 6px 8px;
      cursor: pointer;
      border-radius: 3px;
    }
    .subtask-item:hover {
      background-color: var(--vscode-list-hoverBackground);
    }
    .status-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      margin-right: 8px;
      flex-shrink: 0;
    }
    .subtask-name {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .add-subtask-form {
      display: flex;
      gap: 8px;
    }
    .add-subtask-form input {
      flex: 1;
    }
    .no-subtasks {
      color: var(--vscode-descriptionForeground);
      font-style: italic;
      margin-bottom: 12px;
    }
  </style>
</head>
<body>
  <h1>📋 Task Details</h1>

  <div class="meta-info">
    <p><span class="meta-label">List:</span> ${escapeHtml(task.list?.name || 'Unknown')}</p>
    <p><span class="meta-label">Created:</span> ${task.date_created ? new Date(parseInt(task.date_created)).toLocaleDateString() : 'Unknown'}</p>
    ${task.due_date ? `<p><span class="meta-label">Due:</span> ${new Date(parseInt(task.due_date)).toLocaleDateString()}</p>` : ''}
    ${task.assignees?.length > 0 ? `<p><span class="meta-label">Assignees:</span> ${task.assignees.map(a => escapeHtml(a.username)).join(', ')}</p>` : ''}
    ${task.priority ? `<p><span class="meta-label">Priority:</span> ${escapeHtml(task.priority.priority)}</p>` : ''}
    ${task.time_spent ? `<p><span class="meta-label">Time Spent:</span> ${this._formatDuration(task.time_spent)}</p>` : ''}
    ${jiraTicket ? `<p><span class="meta-label">Jira:</span> <a href="#" id="jiraLink" style="color: var(--vscode-textLink-foreground);">${escapeHtml(jiraTicket)}</a></p>` : ''}
  </div>

  <div class="subtasks-section">
    <h3>Subtasks (${task.subtasks?.length || 0})</h3>
    <div class="subtask-list">
      ${task.subtasks && task.subtasks.length > 0
        ? task.subtasks.map(st => `
          <div class="subtask-item" data-id="${st.id}">
            <span class="status-dot" style="background-color: ${st.status?.color || '#666'}"></span>
            <span class="subtask-name">${escapeHtml(st.name)}</span>
          </div>
        `).join('')
        : '<p class="no-subtasks">No subtasks</p>'
      }
    </div>
    ${task.list?.id ? `
    <div class="add-subtask-form">
      <input type="text" id="newSubtaskName" placeholder="Add a subtask...">
      <button type="button" class="secondary" id="addSubtaskBtn">Add</button>
    </div>
    ` : ''}
  </div>

  <form id="taskForm">
    <div class="form-group">
      <label for="name">Task Name</label>
      <input type="text" id="name" name="name" value="${escapeHtml(task.name)}" required>
    </div>

    <div class="form-group">
      <label for="status">Status</label>
      <select id="status" name="status">
        ${statusOptions.map(s => `<option value="${escapeHtml(s)}" ${s.toLowerCase() === currentStatus.toLowerCase() ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
      </select>
    </div>

    <div class="form-group">
      <label for="description">Description</label>
      <textarea id="description" name="description">${escapeHtml(description)}</textarea>
    </div>

    <div class="button-row">
      <button type="submit" class="primary" id="saveBtn">Save Changes</button>
      <button type="button" class="secondary" id="openExternalBtn">Open in ClickUp</button>
      <span class="saving-indicator" id="savingIndicator">Saving...</span>
    </div>
  </form>

  <script>
    const vscode = acquireVsCodeApi();
    const form = document.getElementById('taskForm');
    const saveBtn = document.getElementById('saveBtn');
    const savingIndicator = document.getElementById('savingIndicator');
    const openExternalBtn = document.getElementById('openExternalBtn');

    form.addEventListener('submit', (e) => {
      e.preventDefault();

      saveBtn.disabled = true;
      savingIndicator.classList.add('active');

      const data = {
        name: document.getElementById('name').value,
        description: document.getElementById('description').value,
        status: document.getElementById('status').value
      };

      vscode.postMessage({
        command: 'save',
        data: data
      });
    });

    openExternalBtn.addEventListener('click', () => {
      vscode.postMessage({ command: 'openExternal' });
    });

    const jiraLink = document.getElementById('jiraLink');
    if (jiraLink) {
      jiraLink.addEventListener('click', (e) => {
        e.preventDefault();
        vscode.postMessage({ command: 'openJira' });
      });
    }

    // Subtask click handlers
    document.querySelectorAll('.subtask-item').forEach(item => {
      item.addEventListener('click', () => {
        const subtaskId = item.dataset.id;
        vscode.postMessage({ command: 'openSubtask', subtaskId });
      });
    });

    // Add subtask form
    const addSubtaskBtn = document.getElementById('addSubtaskBtn');
    const newSubtaskInput = document.getElementById('newSubtaskName');
    if (addSubtaskBtn && newSubtaskInput) {
      addSubtaskBtn.addEventListener('click', () => {
        const name = newSubtaskInput.value.trim();
        if (name) {
          addSubtaskBtn.disabled = true;
          vscode.postMessage({ command: 'createSubtask', name });
        }
      });
      newSubtaskInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addSubtaskBtn.click();
        }
      });
    }

    window.addEventListener('message', (event) => {
      const message = event.data;
      switch (message.command) {
        case 'saved':
          saveBtn.disabled = false;
          savingIndicator.classList.remove('active');
          break;
        case 'saveError':
          saveBtn.disabled = false;
          savingIndicator.classList.remove('active');
          break;
        case 'subtaskCreated':
          if (newSubtaskInput) newSubtaskInput.value = '';
          if (addSubtaskBtn) addSubtaskBtn.disabled = false;
          break;
        case 'subtaskError':
          if (addSubtaskBtn) addSubtaskBtn.disabled = false;
          break;
      }
    });
  </script>
</body>
</html>`;
  }

  private _formatDuration(ms: number): string {
    const hours = Math.floor(ms / (1000 * 60 * 60));
    const minutes = Math.floor((ms % (1000 * 60 * 60)) / (1000 * 60));
    if (hours > 0) {
      return `${hours}h ${minutes}m`;
    }
    return `${minutes}m`;
  }

  public dispose() {
    TaskDetailPanel.currentPanel = undefined;

    this._panel.dispose();

    while (this._disposables.length) {
      const disposable = this._disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
