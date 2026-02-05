import * as vscode from 'vscode';
import { ClickUpApi } from './clickupApi';
import { ClickUpTeam, ClickUpSpace, ClickUpList, WorkspaceMapping } from './types';

type ProjectNode = TeamNode | SpaceNode | ListNode | LinkedHeaderNode | ArchivedSectionNode | PrioritySectionNode;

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
  archived?: boolean;
  priority?: {
    id: string;
    priority: string;
    color: string;
  };
}

interface LinkedHeaderNode {
  type: 'linked-header';
  id: string;
  name: string;
}

interface ArchivedSectionNode {
  type: 'archived-section';
  spaceId: string;
  spaceName: string;
  teamId: string;
  teamName: string;
}

interface PrioritySectionNode {
  type: 'priority-section';
  priorityId: string; // '1', '2', '3', '4', or 'none'
  priorityName: string;
  priorityColor: string;
  spaceId: string;
  spaceName: string;
  teamId: string;
  teamName: string;
}

export class ProjectTreeProvider implements vscode.TreeDataProvider<ProjectTreeItem>, vscode.TreeDragAndDropController<ProjectTreeItem> {
  private _onDidChangeTreeData: vscode.EventEmitter<ProjectTreeItem | undefined | null | void> = new vscode.EventEmitter<ProjectTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData: vscode.Event<ProjectTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

  // Drag and drop support
  readonly dropMimeTypes = ['application/vnd.code.tree.clickupprojects'];
  readonly dragMimeTypes = ['application/vnd.code.tree.clickupprojects'];

  private api: ClickUpApi | undefined;
  private currentMapping: WorkspaceMapping | undefined;
  private selectedProjectId: string | undefined; // Currently viewing (not necessarily linked)

  private _onProjectSelected: ((mapping: WorkspaceMapping) => void) | undefined;
  private _onPriorityChanged: ((listId: string, priority: 'urgent' | 'high' | 'normal' | 'low' | null) => Promise<void>) | undefined;

  constructor() {}

  setOnPriorityChanged(callback: (listId: string, priority: 'urgent' | 'high' | 'normal' | 'low' | null) => Promise<void>) {
    this._onPriorityChanged = callback;
  }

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
    console.log('[ClickUp Projects] getChildren called, element:', element?.label, 'api:', !!this.api);

    if (!this.api) {
      console.log('[ClickUp Projects] No API - showing token message');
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
        console.log('[ClickUp Projects] Fetching teams...');
        const teams = await this.api.getTeams();
        console.log('[ClickUp Projects] Got teams:', teams.length, teams.map(t => t.name));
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
        // Show lists in space grouped by priority + Archived section
        const lists = await this.api.getLists(element.nodeId);
        const spaceNode = element.node as SpaceNode;

        // Group lists by priority
        const priorityGroups: { [key: string]: typeof lists } = {
          'urgent': [],
          'high': [],
          'normal': [],
          'low': [],
          'none': []
        };

        for (const list of lists) {
          const priorityValue = list.priority?.priority?.toLowerCase() || 'none';
          if (priorityGroups[priorityValue]) {
            priorityGroups[priorityValue].push(list);
          } else {
            priorityGroups['none'].push(list);
          }
        }

        const items: ProjectTreeItem[] = [];

        // Priority display info (ordered by importance)
        const priorityOrder = ['urgent', 'high', 'normal', 'low', 'none'];
        const priorityInfo: { [key: string]: { name: string; color: string } } = {
          'urgent': { name: '🔴 Urgent', color: '#f50057' },
          'high': { name: '🟠 High', color: '#f8ae00' },
          'normal': { name: '🔵 Normal', color: '#6fddff' },
          'low': { name: '⚪ Low', color: '#d8d8d8' },
          'none': { name: 'No Priority', color: '#808080' }
        };

        // Create priority sections for non-empty groups (in priority order)
        for (const priorityKey of priorityOrder) {
          const priorityLists = priorityGroups[priorityKey];
          if (priorityLists.length === 0) continue;

          const info = priorityInfo[priorityKey];
          const priorityNode: PrioritySectionNode = {
            type: 'priority-section',
            priorityId: priorityKey,
            priorityName: info.name,
            priorityColor: info.color,
            spaceId: element.nodeId,
            spaceName: element.label as string,
            teamId: spaceNode.teamId,
            teamName: spaceNode.teamName
          };

          items.push(new ProjectTreeItem(
            `${info.name} (${priorityLists.length})`,
            'priority-section',
            `priority:${priorityKey}:${element.nodeId}`,
            priorityNode,
            false,
            false,
            vscode.TreeItemCollapsibleState.Expanded
          ));
        }

        // Add Archived section at the end
        const archivedNode: ArchivedSectionNode = {
          type: 'archived-section',
          spaceId: element.nodeId,
          spaceName: element.label as string,
          teamId: spaceNode.teamId,
          teamName: spaceNode.teamName
        };
        items.push(new ProjectTreeItem(
          'Archived',
          'archived-section',
          `archived:${element.nodeId}`,
          archivedNode,
          false,
          false,
          vscode.TreeItemCollapsibleState.Collapsed
        ));

        return items;
      }

      if (element.nodeType === 'priority-section' && element.node.type === 'priority-section') {
        // Show lists within this priority section
        const priorityNode = element.node as PrioritySectionNode;
        const lists = await this.api.getLists(priorityNode.spaceId);

        // Filter lists by this priority
        const filteredLists = lists.filter(list => {
          const listPriorityValue = list.priority?.priority?.toLowerCase() || 'none';
          return listPriorityValue === priorityNode.priorityId;
        });

        return filteredLists.map(list => {
          const node: ListNode = {
            type: 'list',
            id: list.id,
            name: list.name,
            spaceId: priorityNode.spaceId,
            spaceName: priorityNode.spaceName,
            teamId: priorityNode.teamId,
            teamName: priorityNode.teamName,
            taskCount: list.task_count,
            priority: list.priority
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

      if (element.nodeType === 'archived-section' && element.node.type === 'archived-section') {
        // Show archived lists in space
        const archivedNode = element.node as ArchivedSectionNode;
        const archivedLists = await this.api.getArchivedLists(archivedNode.spaceId);

        if (archivedLists.length === 0) {
          return [new ProjectTreeItem(
            'No archived projects',
            'info',
            '',
            { type: 'team', id: '', name: '' },
            false,
            false
          )];
        }

        return archivedLists.map(list => {
          const node: ListNode = {
            type: 'list',
            id: list.id,
            name: list.name,
            spaceId: archivedNode.spaceId,
            spaceName: archivedNode.spaceName,
            teamId: archivedNode.teamId,
            teamName: archivedNode.teamName,
            taskCount: list.task_count,
            archived: true
          };
          return new ProjectTreeItem(
            list.name,
            'list',
            list.id,
            node,
            false,
            false,
            vscode.TreeItemCollapsibleState.None,
            true // isArchived
          );
        });
      }

      return [];
    } catch (error: any) {
      console.error('Error fetching projects:', error);
      return [new ProjectTreeItem(`Error: ${error.message}`, 'error', '', { type: 'team', id: '', name: '' }, false, false)];
    }
  }

  // Drag and drop handlers
  handleDrag(source: readonly ProjectTreeItem[], dataTransfer: vscode.DataTransfer, token: vscode.CancellationToken): void {
    // Only allow dragging lists
    const lists = source.filter(item => item.nodeType === 'list' && !item.isArchived);
    if (lists.length === 0) return;

    dataTransfer.set('application/vnd.code.tree.clickupprojects', new vscode.DataTransferItem(lists));
  }

  async handleDrop(target: ProjectTreeItem | undefined, dataTransfer: vscode.DataTransfer, token: vscode.CancellationToken): Promise<void> {
    const transferItem = dataTransfer.get('application/vnd.code.tree.clickupprojects');
    if (!transferItem) return;

    const draggedItems: ProjectTreeItem[] = transferItem.value;
    if (!draggedItems || draggedItems.length === 0) return;

    // Only allow dropping on priority sections
    if (!target || target.nodeType !== 'priority-section') {
      return;
    }

    const priorityNode = target.node as PrioritySectionNode;
    const newPriority = priorityNode.priorityId === 'none' ? null : priorityNode.priorityId as 'urgent' | 'high' | 'normal' | 'low';

    // Update priority for each dragged list
    for (const item of draggedItems) {
      if (item.nodeType !== 'list' || !item.node || item.node.type !== 'list') continue;

      const listNode = item.node as ListNode;
      const currentPriority = listNode.priority?.priority?.toLowerCase() || 'none';

      // Skip if already at this priority
      if (currentPriority === priorityNode.priorityId) continue;

      // Call the callback to update priority via API
      if (this._onPriorityChanged) {
        try {
          await this._onPriorityChanged(listNode.id, newPriority);
        } catch (error: any) {
          vscode.window.showErrorMessage(`Failed to update priority: ${error.message}`);
          return;
        }
      }
    }

    // Refresh the tree
    this.refresh();
  }
}

export class ProjectTreeItem extends vscode.TreeItem {
  constructor(
    public readonly label: string,
    public readonly nodeType: 'team' | 'space' | 'list' | 'linked-header' | 'archived-section' | 'priority-section' | 'info' | 'error',
    public readonly nodeId: string,
    public readonly node: ProjectNode,
    public readonly isLinked: boolean,
    public readonly isSelected: boolean,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    public readonly isArchived: boolean = false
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

    // Archived section styling
    if (nodeType === 'archived-section') {
      this.iconPath = new vscode.ThemeIcon('archive');
      this.contextValue = 'archivedSection';
      return;
    }

    // Priority section styling
    if (nodeType === 'priority-section') {
      this.iconPath = new vscode.ThemeIcon('list-filter');
      this.contextValue = 'prioritySection';
      return;
    }

    // Set description
    if (isArchived) {
      this.description = 'archived';
    } else if (isLinked) {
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
      if (isArchived) {
        this.iconPath = new vscode.ThemeIcon('archive', new vscode.ThemeColor('disabledForeground'));
      } else {
        this.iconPath = new vscode.ThemeIcon(isLinked ? 'folder-active' : 'list-flat');
      }
    }

    // Context for menus
    if (nodeType === 'list' || nodeType === 'space') {
      if (isArchived) {
        this.contextValue = 'archivedProject';
      } else if (isLinked) {
        this.contextValue = 'linkedProject';
      } else {
        this.contextValue = 'project';
      }
    }

    // Click to select (view tasks) - but not for archived projects
    if ((nodeType === 'list' || nodeType === 'space') && !isArchived) {
      this.command = {
        command: 'clickup.selectProject',
        title: 'View Tasks',
        arguments: [this]
      };
    }
  }
}
