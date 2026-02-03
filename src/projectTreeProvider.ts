import * as vscode from 'vscode';
import { ClickUpApi } from './clickupApi';
import { ClickUpTeam, ClickUpSpace, ClickUpList, WorkspaceMapping } from './types';

type ProjectNode = TeamNode | SpaceNode | ListNode | LinkedHeaderNode;

interface TeamNode {
  type: 'team';
  id: string;
  name: string;
}

interface SpaceNode {
  type: 'space';
  id: string;
  name: string;
  teamId: string;
  teamName: string;
}

interface ListNode {
  type: 'list';
  id: string;
  name: string;
  spaceId: string;
  spaceName: string;
  teamId: string;
  teamName: string;
  taskCount: number;
}

interface LinkedHeaderNode {
  type: 'linked-header';
  id: string;
  name: string;
}

export class ProjectTreeProvider implements vscode.TreeDataProvider<ProjectTreeItem> {
  private _onDidChangeTreeData: vscode.EventEmitter<ProjectTreeItem | undefined | null | void> = new vscode.EventEmitter<ProjectTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData: vscode.Event<ProjectTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

  private api: ClickUpApi | undefined;
  private currentMapping: WorkspaceMapping | undefined;
  private selectedProjectId: string | undefined; // Currently viewing (not necessarily linked)

  private _onProjectSelected: ((mapping: WorkspaceMapping) => void) | undefined;

  constructor() {}

  setApi(api: ClickUpApi) {
    this.api = api;
  }

  setCurrentMapping(mapping: WorkspaceMapping | undefined) {
    this.currentMapping = mapping;
    // Also set as selected by default
    if (mapping?.listId) {
      this.selectedProjectId = `list:${mapping.listId}`;
    } else if (mapping?.spaceId) {
      this.selectedProjectId = `space:${mapping.spaceId}`;
    } else if (mapping?.teamId) {
      this.selectedProjectId = `team:${mapping.teamId}`;
    }
  }

  getCurrentMapping(): WorkspaceMapping | undefined {
    return this.currentMapping;
  }

  setOnProjectSelected(callback: (mapping: WorkspaceMapping) => void) {
    this._onProjectSelected = callback;
  }

  selectProject(item: ProjectTreeItem) {
    // Handle linked-header click - use the current mapping
    if (item.nodeType === 'linked-header') {
      if (this.currentMapping) {
        const nodeType = this.currentMapping.listId ? 'list' : 'space';
        const nodeId = this.currentMapping.listId || this.currentMapping.spaceId || '';
        this.selectedProjectId = `${nodeType}:${nodeId}`;

        if (this._onProjectSelected) {
          this._onProjectSelected(this.currentMapping);
        }
      }
      this.refresh();
      return;
    }

    this.selectedProjectId = `${item.nodeType}:${item.nodeId}`;

    // Build a mapping for the selected project
    let mapping: WorkspaceMapping = {};

    if (item.nodeType === 'list' && item.node.type === 'list') {
      mapping = {
        teamId: item.node.teamId,
        teamName: item.node.teamName,
        spaceId: item.node.spaceId,
        spaceName: item.node.spaceName,
        listId: item.node.id,
        listName: item.node.name
      };
    } else if (item.nodeType === 'space' && item.node.type === 'space') {
      mapping = {
        teamId: item.node.teamId,
        teamName: item.node.teamName,
        spaceId: item.node.id,
        spaceName: item.node.name
      };
    } else if (item.nodeType === 'team') {
      mapping = {
        teamId: item.nodeId,
        teamName: item.label as string
      };
    }

    if (this._onProjectSelected) {
      this._onProjectSelected(mapping);
    }

    this.refresh();
  }

  isLinked(nodeType: string, nodeId: string): boolean {
    if (!this.currentMapping) return false;

    if (nodeType === 'list' && this.currentMapping.listId === nodeId) return true;
    if (nodeType === 'space' && !this.currentMapping.listId && this.currentMapping.spaceId === nodeId) return true;
    if (nodeType === 'team' && !this.currentMapping.spaceId && this.currentMapping.teamId === nodeId) return true;

    return false;
  }

  isSelected(nodeType: string, nodeId: string): boolean {
    return this.selectedProjectId === `${nodeType}:${nodeId}`;
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: ProjectTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: ProjectTreeItem): Promise<ProjectTreeItem[]> {
    if (!this.api) {
      return [new ProjectTreeItem('Set API token to get started', 'info', '', { type: 'team', id: '', name: '' }, false, false)];
    }

    try {
      if (!element) {
        // Root level - show linked project header first, then teams
        const items: ProjectTreeItem[] = [];

        // Add linked project header if there's a mapping
        if (this.currentMapping && (this.currentMapping.listId || this.currentMapping.spaceId)) {
          const linkedName = this.currentMapping.listName || this.currentMapping.spaceName || 'Linked Project';
          const linkedId = this.currentMapping.listId || this.currentMapping.spaceId || '';
          const node: LinkedHeaderNode = { type: 'linked-header', id: linkedId, name: linkedName };

          items.push(new ProjectTreeItem(
            linkedName,
            'linked-header',
            linkedId,
            node,
            true,
            this.isSelected(this.currentMapping.listId ? 'list' : 'space', linkedId),
            vscode.TreeItemCollapsibleState.None
          ));
        }

        // Then show all teams
        const teams = await this.api.getTeams();
        for (const team of teams) {
          const node: TeamNode = { type: 'team', id: team.id, name: team.name };
          const isLinked = this.isLinked('team', team.id);
          const isSelected = this.isSelected('team', team.id);
          items.push(new ProjectTreeItem(
            team.name,
            'team',
            team.id,
            node,
            isLinked,
            isSelected,
            vscode.TreeItemCollapsibleState.Expanded
          ));
        }

        return items;
      }

      if (element.nodeType === 'team') {
        // Show spaces in team
        const spaces = await this.api.getSpaces(element.nodeId);
        return spaces.map(space => {
          const node: SpaceNode = {
            type: 'space',
            id: space.id,
            name: space.name,
            teamId: element.nodeId,
            teamName: element.label as string
          };
          const isLinked = this.isLinked('space', space.id);
          const isSelected = this.isSelected('space', space.id);
          return new ProjectTreeItem(
            space.name,
            'space',
            space.id,
            node,
            isLinked,
            isSelected,
            vscode.TreeItemCollapsibleState.Collapsed
          );
        });
      }

      if (element.nodeType === 'space' && element.node.type === 'space') {
        // Show lists in space
        const lists = await this.api.getLists(element.nodeId);
        return lists.map(list => {
          const spaceNode = element.node as SpaceNode;
          const node: ListNode = {
            type: 'list',
            id: list.id,
            name: list.name,
            spaceId: element.nodeId,
            spaceName: element.label as string,
            teamId: spaceNode.teamId,
            teamName: spaceNode.teamName,
            taskCount: list.task_count
          };
          const isLinked = this.isLinked('list', list.id);
          const isSelected = this.isSelected('list', list.id);
          return new ProjectTreeItem(
            list.name,
            'list',
            list.id,
            node,
            isLinked,
            isSelected,
            vscode.TreeItemCollapsibleState.None
          );
        });
      }

      return [];
    } catch (error: any) {
      console.error('Error fetching projects:', error);
      return [new ProjectTreeItem(`Error: ${error.message}`, 'error', '', { type: 'team', id: '', name: '' }, false, false)];
    }
  }
}

export class ProjectTreeItem extends vscode.TreeItem {
  constructor(
    public readonly label: string,
    public readonly nodeType: 'team' | 'space' | 'list' | 'linked-header' | 'info' | 'error',
    public readonly nodeId: string,
    public readonly node: ProjectNode,
    public readonly isLinked: boolean,
    public readonly isSelected: boolean,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None
  ) {
    super(label, collapsibleState);

    if (nodeType === 'info' || nodeType === 'error') {
      this.iconPath = new vscode.ThemeIcon(nodeType === 'error' ? 'error' : 'info');
      return;
    }

    // Special styling for linked project header
    if (nodeType === 'linked-header') {
      this.iconPath = new vscode.ThemeIcon('pinned', new vscode.ThemeColor('charts.green'));
      this.description = '📌 Linked to this folder';
      this.contextValue = 'linkedProjectHeader';
      this.command = {
        command: 'clickup.selectProject',
        title: 'View Tasks',
        arguments: [this]
      };
      return;
    }

    // Set description
    if (isLinked) {
      this.description = '✓ Linked';
    } else if (isSelected) {
      this.description = '← Viewing';
    } else if (nodeType === 'list' && node.type === 'list') {
      this.description = `${node.taskCount} tasks`;
    }

    // Set icon
    if (nodeType === 'team') {
      this.iconPath = new vscode.ThemeIcon('organization');
    } else if (nodeType === 'space') {
      this.iconPath = new vscode.ThemeIcon('folder-library');
    } else if (nodeType === 'list') {
      this.iconPath = new vscode.ThemeIcon(isLinked ? 'folder-active' : 'list-flat');
    }

    // Context for menus
    if (nodeType === 'list' || nodeType === 'space') {
      this.contextValue = isLinked ? 'linkedProject' : 'project';
    }

    // Click to select (view tasks)
    if (nodeType === 'list' || nodeType === 'space') {
      this.command = {
        command: 'clickup.selectProject',
        title: 'View Tasks',
        arguments: [this]
      };
    }
  }
}
