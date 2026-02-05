import * as vscode from 'vscode';
import { ClickUpApi } from './clickupApi';
import { ClickUpList } from './types';

interface FocusItem {
  listId: string;
  listName: string;
  spaceId: string;
  spaceName: string;
  teamId: string;
  teamName: string;
  taskCount?: number;
}

export class FocusTreeProvider implements vscode.TreeDataProvider<FocusTreeItem> {
  private _onDidChangeTreeData: vscode.EventEmitter<FocusTreeItem | undefined | null | void> = new vscode.EventEmitter<FocusTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData: vscode.Event<FocusTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

  private api: ClickUpApi | undefined;
  private focusItems: FocusItem[] = [];
  private _onFocusChanged: ((items: FocusItem[]) => void) | undefined;
  private _onListSelected: ((item: FocusItem) => void) | undefined;

  constructor() {}

  setApi(api: ClickUpApi) {
    this.api = api;
  }

  setFocusItems(items: FocusItem[]) {
    this.focusItems = items;
    this.refresh();
  }

  getFocusItems(): FocusItem[] {
    return this.focusItems;
  }

  setOnFocusChanged(callback: (items: FocusItem[]) => void) {
    this._onFocusChanged = callback;
  }

  setOnListSelected(callback: (item: FocusItem) => void) {
    this._onListSelected = callback;
  }

  addToFocus(item: FocusItem) {
    // Check if already in focus
    if (this.focusItems.some(f => f.listId === item.listId)) {
      return;
    }
    this.focusItems.push(item);
    this._onFocusChanged?.(this.focusItems);
    this.refresh();
  }

  removeFromFocus(listId: string) {
    this.focusItems = this.focusItems.filter(f => f.listId !== listId);
    this._onFocusChanged?.(this.focusItems);
    this.refresh();
  }

  clearFocus() {
    this.focusItems = [];
    this._onFocusChanged?.(this.focusItems);
    this.refresh();
  }

  isInFocus(listId: string): boolean {
    return this.focusItems.some(f => f.listId === listId);
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: FocusTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: FocusTreeItem): Promise<FocusTreeItem[]> {
    if (element) {
      return []; // No children for list items
    }

    if (!this.api) {
      return [new FocusTreeItem('Set API token to get started', 'info', undefined)];
    }

    if (this.focusItems.length === 0) {
      return [new FocusTreeItem('No lists in focus', 'info', undefined, 'Right-click a list to add it here')];
    }

    // Fetch fresh task counts for each list
    const items: FocusTreeItem[] = [];
    for (const focusItem of this.focusItems) {
      try {
        const list = await this.api.getList(focusItem.listId);
        items.push(new FocusTreeItem(
          focusItem.listName,
          'list',
          { ...focusItem, taskCount: list.task_count },
          `${list.task_count} tasks · ${focusItem.spaceName}`
        ));
      } catch {
        // List might have been deleted, still show it
        items.push(new FocusTreeItem(
          focusItem.listName,
          'list',
          focusItem,
          focusItem.spaceName
        ));
      }
    }

    return items;
  }
}

export class FocusTreeItem extends vscode.TreeItem {
  constructor(
    public readonly label: string,
    public readonly itemType: 'list' | 'info',
    public readonly focusItem: FocusItem | undefined,
    description?: string
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);

    this.description = description;

    if (itemType === 'info') {
      this.iconPath = new vscode.ThemeIcon('info');
      return;
    }

    // List item
    this.iconPath = new vscode.ThemeIcon('target', new vscode.ThemeColor('charts.yellow'));
    this.contextValue = 'focusList';

    // Click to select/view the list
    if (focusItem) {
      this.command = {
        command: 'clickup.selectFocusList',
        title: 'View Tasks',
        arguments: [this]
      };
    }
  }
}
