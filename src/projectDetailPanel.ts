import * as vscode from 'vscode';
import { ClickUpApi } from './clickupApi';
import { ClickUpList } from './types';

export class ProjectDetailPanel {
  public static currentPanel: ProjectDetailPanel | undefined;
  private readonly _panel: vscode.WebviewPanel;
  private _list: ClickUpList;
  private _api: ClickUpApi;
  private _disposables: vscode.Disposable[] = [];
  private _onProjectUpdated: (() => void) | undefined;

  private constructor(panel: vscode.WebviewPanel, list: ClickUpList, api: ClickUpApi) {
    this._panel = panel;
    this._list = list;
    this._api = api;

    this._update();

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    this._panel.webview.onDidReceiveMessage(
      async (message) => {
        switch (message.command) {
          case 'save':
            await this._saveProject(message.data);
            break;
        }
      },
      null,
      this._disposables
    );
  }

  public static createOrShow(list: ClickUpList, api: ClickUpApi, onProjectUpdated?: () => void) {
    const column = vscode.ViewColumn.Active;

    if (ProjectDetailPanel.currentPanel) {
      ProjectDetailPanel.currentPanel._list = list;
      ProjectDetailPanel.currentPanel._onProjectUpdated = onProjectUpdated;
      ProjectDetailPanel.currentPanel._update();
      ProjectDetailPanel.currentPanel._panel.reveal(column);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'clickupProjectDetail',
      `Project: ${list.name}`,
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    ProjectDetailPanel.currentPanel = new ProjectDetailPanel(panel, list, api);
    ProjectDetailPanel.currentPanel._onProjectUpdated = onProjectUpdated;
  }

  private async _saveProject(data: { name: string }) {
    try {
      const response = await this._api.updateList(this._list.id, {
        name: data.name
      });

      this._list = { ...this._list, ...response };
      this._panel.title = `Project: ${data.name}`;

      this._panel.webview.postMessage({ command: 'saved' });

      if (this._onProjectUpdated) {
        this._onProjectUpdated();
      }

      vscode.window.showInformationMessage('Project saved!');
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to save: ${error.message}`);
      this._panel.webview.postMessage({ command: 'saveError', error: error.message });
    }
  }

  private _update() {
    this._panel.title = `Project: ${this._list.name}`;
    this._panel.webview.html = this._getHtmlContent();
  }

  private _getHtmlContent(): string {
    const list = this._list;

    const escapeHtml = (str: string) => {
      return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    };

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Project Details</title>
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
    .task-count {
      display: inline-block;
      background-color: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      padding: 2px 8px;
      border-radius: 10px;
      font-size: 0.85em;
    }
  </style>
</head>
<body>
  <h1>📁 Project Details</h1>

  <div class="meta-info">
    <p><span class="meta-label">Space:</span> ${escapeHtml(list.space?.name || 'Unknown')}</p>
    ${list.folder ? `<p><span class="meta-label">Folder:</span> ${escapeHtml(list.folder.name)}</p>` : ''}
    <p><span class="meta-label">Tasks:</span> <span class="task-count">${list.task_count || 0}</span></p>
    ${list.status ? `<p><span class="meta-label">Status:</span> ${escapeHtml(list.status.status)}</p>` : ''}
  </div>

  <form id="projectForm">
    <div class="form-group">
      <label for="name">Project Name</label>
      <input type="text" id="name" name="name" value="${escapeHtml(list.name)}" required>
    </div>

    <div class="button-row">
      <button type="submit" class="primary" id="saveBtn">Save Changes</button>
      <span class="saving-indicator" id="savingIndicator">Saving...</span>
    </div>
  </form>

  <script>
    const vscode = acquireVsCodeApi();
    const form = document.getElementById('projectForm');
    const saveBtn = document.getElementById('saveBtn');
    const savingIndicator = document.getElementById('savingIndicator');

    form.addEventListener('submit', (e) => {
      e.preventDefault();

      saveBtn.disabled = true;
      savingIndicator.classList.add('active');

      const data = {
        name: document.getElementById('name').value
      };

      vscode.postMessage({
        command: 'save',
        data: data
      });
    });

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
      }
    });
  </script>
</body>
</html>`;
  }

  public dispose() {
    ProjectDetailPanel.currentPanel = undefined;

    this._panel.dispose();

    while (this._disposables.length) {
      const disposable = this._disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
