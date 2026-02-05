import * as vscode from 'vscode';
import { ClickUpApi } from './clickupApi';
import { ClickUpTask, WorkspaceMapping } from './types';

const TOP_PRIORITY_MIME_TYPE = 'application/vnd.code.tree.clickuptasks';

export class TaskTreeProvider implements vscode.TreeDataProvider<TaskTreeItem>, vscode.TreeDragAndDropController<TaskTreeItem> {
  private _onDidChangeTreeData: vscode.EventEmitter<TaskTreeItem | undefined | null | void> = new vscode.EventEmitter<TaskTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData: vscode.Event<TaskTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

  // Drag and drop support
  dropMimeTypes = [TOP_PRIORITY_MIME_TYPE];
  dragMimeTypes = [TOP_PRIORITY_MIME_TYPE];

  private api: ClickUpApi | undefined;
  private mapping: WorkspaceMapping | undefined;
  private tasks: ClickUpTask[] = [];
  private topPriorityTaskIds: Set<string> = new Set();
  private searchFilter: string = '';
  private statuses: Array<{ status: string; type: string; color: string }> = [];

  private onTopPriorityChanged: ((ids: string[]) => void) | undefined;
  private onStatusChanged: ((taskId: string, newStatus: string) => Promise<void>) | undefined;

  constructor() {}

  setSearchFilter(filter: string) {
    this.searchFilter = filter.toLowerCase();
    this.refresh();
  }

  getSearchFilter(): string {
    return this.searchFilter;
  }

  setApi(api: ClickUpApi) {
    this.api = api;
  }

  setMapping(mapping: WorkspaceMapping | undefined) {
    this.mapping = mapping;
  }

  getMapping(): WorkspaceMapping | undefined {
    return this.mapping;
  }

  setTopPriorityTaskIds(ids: string[]) {
    this.topPriorityTaskIds = new Set(ids);
  }

  getTopPriorityTaskIds(): string[] {
    return Array.from(this.topPriorityTaskIds);
  }

  setOnTopPriorityChanged(callback: (ids: string[]) => void) {
    this.onTopPriorityChanged = callback;
  }

  setOnStatusChanged(callback: (taskId: string, newStatus: string) => Promise<void>) {
    this.onStatusChanged = callback;
  }

  setStatuses(statuses: Array<{ status: string; type: string; color: string }>) {
    this.statuses = statuses;
  }

  getStatuses(): Array<{ status: string; type: string; color: string }> {
    return this.statuses;
  }

  private notifyTopPriorityChanged() {
    if (this.onTopPriorityChanged) {
      this.onTopPriorityChanged(this.getTopPriorityTaskIds());
    }
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: TaskTreeItem): vscode.TreeItem {
    return element;
  }

  // Drag and drop implementation
  handleDrag(source: readonly TaskTreeItem[], dataTransfer: vscode.DataTransfer, token: vscode.CancellationToken): void | Thenable<void> {
    const taskItems = source.filter(item => item.itemType === 'task');
    if (taskItems.length > 0) {
      dataTransfer.set(TOP_PRIORITY_MIME_TYPE, new vscode.DataTransferItem(taskItems.map(t => t.taskId)));
    }
  }

  async handleDrop(target: TaskTreeItem | undefined, dataTransfer: vscode.DataTransfer, token: vscode.CancellationToken): Promise<void> {
    const transferItem = dataTransfer.get(TOP_PRIORITY_MIME_TYPE);
    if (!transferItem) {
      return;
    }

    const taskIds: string[] = transferItem.value;

    // Determine if dropping on top priority section or elsewhere
    if (target?.itemType === 'section' && target.sectionType === 'top-priority') {
      // Add to top priority
      for (const id of taskIds) {
        this.topPriorityTaskIds.add(id);
      }
      this.notifyTopPriorityChanged();
      this.refresh();
    } else if (target?.itemType === 'section' && target.sectionType === 'status' && target.statusName) {
      // Dropping on a status section - change task status
      const newStatus = target.statusName;

      // Update status via callback (API call)
      if (this.onStatusChanged) {
        for (const taskId of taskIds) {
          try {
            await this.onStatusChanged(taskId, newStatus);
          } catch (error) {
            console.error(`Failed to update task ${taskId} status:`, error);
          }
        }
      }

      // Remove from top priority if it was there
      for (const id of taskIds) {
        this.topPriorityTaskIds.delete(id);
      }
      this.notifyTopPriorityChanged();
      this.refresh();
    }
  }

  async getChildren(element?: TaskTreeItem): Promise<TaskTreeItem[]> {
    console.log('[ClickUp Tasks] getChildren called, element:', element?.label, 'api:', !!this.api, 'mapping:', !!this.mapping);

    if (!this.api) {
      console.log('[ClickUp Tasks] No API - showing token message');
      return [new TaskTreeItem('Set API token to get started', '', 'info', vscode.TreeItemCollapsibleState.None)];
    }

    if (!this.mapping) {
      console.log('[ClickUp Tasks] No mapping - showing link message');
      return [new TaskTreeItem('Link workspace to ClickUp project', '', 'info', vscode.TreeItemCollapsibleState.None)];
    }

    // If element is a section, return its children
    if (element?.itemType === 'section') {
      return element.children || [];
    }

    // If element is a task with subtasks, return subtask children
    if (element?.itemType === 'task' && element.task?.subtasks && element.task.subtasks.length > 0) {
      return element.task.subtasks.map(subtask =>
        new TaskTreeItem(
          subtask.name,
          subtask.id,
          'task',
          subtask.subtasks && subtask.subtasks.length > 0
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None,
          subtask,
          this.topPriorityTaskIds.has(subtask.id),
          undefined,
          undefined,
          true // isSubtask
        )
      );
    }

    // Root level - fetch tasks and build tree
    try {
      // Fetch tasks based on mapping level
      console.log('[ClickUp Tasks] Fetching tasks, mapping:', JSON.stringify(this.mapping));
      if (this.mapping.listId) {
        this.tasks = await this.api.getTasksInList(this.mapping.listId);
      } else if (this.mapping.spaceId) {
        this.tasks = await this.api.getTasksInSpace(this.mapping.spaceId);
      } else if (this.mapping.teamId) {
        this.tasks = await this.api.getTasksInTeam(this.mapping.teamId);
      } else {
        console.log('[ClickUp Tasks] Invalid mapping');
        return [new TaskTreeItem('Invalid mapping configuration', '', 'error', vscode.TreeItemCollapsibleState.None)];
      }
      console.log('[ClickUp Tasks] Got tasks:', this.tasks.length);

      // Build parent-child hierarchy: ClickUp returns subtasks as flat list with parent field
      // We need to populate each parent's subtasks array
      const taskMap = new Map<string, ClickUpTask>();
      for (const task of this.tasks) {
        taskMap.set(task.id, task);
        // Initialize subtasks array if not present
        if (!task.subtasks) {
          task.subtasks = [];
        }
      }

      // Nest subtasks under their parents
      for (const task of this.tasks) {
        if (task.parent) {
          const parent = taskMap.get(task.parent);
          if (parent) {
            if (!parent.subtasks) {
              parent.subtasks = [];
            }
            // Avoid duplicates
            if (!parent.subtasks.some(st => st.id === task.id)) {
              parent.subtasks.push(task);
            }
          }
        }
      }

      // Filter out subtasks from root level (they'll appear nested under parents)
      // and apply search filter
      let rootTasks = this.tasks.filter(task => !task.parent);

      // Apply search filter if set
      if (this.searchFilter) {
        rootTasks = rootTasks.filter(task =>
          task.name.toLowerCase().includes(this.searchFilter) ||
          task.description?.toLowerCase().includes(this.searchFilter) ||
          task.tags?.some(tag => tag.name.toLowerCase().includes(this.searchFilter))
        );
      }

      if (rootTasks.length === 0) {
        if (this.searchFilter) {
          return [new TaskTreeItem(`No tasks matching "${this.searchFilter}"`, '', 'info', vscode.TreeItemCollapsibleState.None)];
        }
        return [new TaskTreeItem('No open tasks', '', 'info', vscode.TreeItemCollapsibleState.None)];
      }

      // Clean up top priority IDs that no longer exist
      const taskIdSet = new Set(this.tasks.map(t => t.id));
      for (const id of this.topPriorityTaskIds) {
        if (!taskIdSet.has(id)) {
          this.topPriorityTaskIds.delete(id);
        }
      }

      // Separate top priority tasks from regular tasks
      const topPriorityTasks: ClickUpTask[] = [];
      const regularTasks: ClickUpTask[] = [];

      for (const task of rootTasks) {
        if (this.topPriorityTaskIds.has(task.id)) {
          topPriorityTasks.push(task);
        } else {
          regularTasks.push(task);
        }
      }

      const items: TaskTreeItem[] = [];

      // Top Priority Section (always show, even if empty - makes it a drop target)
      const topPriorityChildren: TaskTreeItem[] = topPriorityTasks.map(task =>
        this.createTaskTreeItem(task, true)
      );

      if (topPriorityChildren.length === 0) {
        topPriorityChildren.push(new TaskTreeItem(
          'Drag tasks here',
          '',
          'placeholder',
          vscode.TreeItemCollapsibleState.None
        ));
      }

      const topPrioritySection = new TaskTreeItem(
        `⭐ Top Priority (${topPriorityTasks.length})`,
        '',
        'section',
        vscode.TreeItemCollapsibleState.Expanded,
        undefined,
        false,
        'top-priority',
        topPriorityChildren
      );
      items.push(topPrioritySection);

      // Group remaining tasks by status
      const tasksByStatus = new Map<string, ClickUpTask[]>();
      for (const task of regularTasks) {
        const status = task.status.status;
        if (!tasksByStatus.has(status)) {
          tasksByStatus.set(status, []);
        }
        tasksByStatus.get(status)!.push(task);
      }

      // Create status sections for ALL statuses (not just ones with tasks)
      // Filter out 'closed' type statuses since we're showing open tasks
      // Reverse order so "in progress" appears at top, backlog items at bottom
      const openStatuses = this.statuses.filter(s => s.type !== 'closed').reverse();

      if (openStatuses.length > 0) {
        // Use the ordered statuses from ClickUp
        for (const statusInfo of openStatuses) {
          const statusTasks = tasksByStatus.get(statusInfo.status) || [];
          const statusChildren: TaskTreeItem[] = statusTasks.map(task =>
            this.createTaskTreeItem(task, false)
          );

          // Add placeholder for empty sections
          if (statusChildren.length === 0) {
            statusChildren.push(new TaskTreeItem(
              'No tasks',
              '',
              'placeholder',
              vscode.TreeItemCollapsibleState.None
            ));
          }

          const statusSection = new TaskTreeItem(
            `${statusInfo.status} (${statusTasks.length})`,
            '',
            'section',
            statusTasks.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
            undefined,
            false,
            'status',
            statusChildren,
            false,
            statusInfo.status,
            statusInfo.color
          );
          items.push(statusSection);
        }
      } else {
        // Fallback: no statuses loaded, use statuses from tasks (old behavior)
        for (const [status, statusTasks] of tasksByStatus) {
          const statusChildren: TaskTreeItem[] = statusTasks.map(task =>
            this.createTaskTreeItem(task, false)
          );

          const statusSection = new TaskTreeItem(
            `${status} (${statusTasks.length})`,
            '',
            'section',
            vscode.TreeItemCollapsibleState.Expanded,
            undefined,
            false,
            'status',
            statusChildren,
            false,
            status
          );
          items.push(statusSection);
        }
      }

      return items;

    } catch (error: any) {
      console.error('Error fetching tasks:', error);
      return [new TaskTreeItem(`Error: ${error.message}`, '', 'error', vscode.TreeItemCollapsibleState.None)];
    }
  }

  private createTaskTreeItem(task: ClickUpTask, isTopPriority: boolean): TaskTreeItem {
    const hasSubtasks = task.subtasks && task.subtasks.length > 0;
    return new TaskTreeItem(
      task.name,
      task.id,
      'task',
      hasSubtasks ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      task,
      isTopPriority
    );
  }

  // Command to manually add/remove from top priority via context menu
  addToTopPriority(taskId: string) {
    this.topPriorityTaskIds.add(taskId);
    this.notifyTopPriorityChanged();
    this.refresh();
  }

  removeFromTopPriority(taskId: string) {
    this.topPriorityTaskIds.delete(taskId);
    this.notifyTopPriorityChanged();
    this.refresh();
  }
}

export class TaskTreeItem extends vscode.TreeItem {
  children?: TaskTreeItem[];
  sectionType?: 'top-priority' | 'status';
  statusName?: string; // The actual status name for status sections (used for drag-drop)
  statusColor?: string; // The color of the status

  constructor(
    public readonly label: string,
    public readonly taskId: string,
    public readonly itemType: 'task' | 'section' | 'info' | 'error' | 'placeholder',
    public readonly collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly task?: ClickUpTask,
    public readonly isTopPriority: boolean = false,
    sectionType?: 'top-priority' | 'status',
    children?: TaskTreeItem[],
    public readonly isSubtask: boolean = false,
    statusName?: string,
    statusColor?: string
  ) {
    super(label, collapsibleState);
    this.sectionType = sectionType;
    this.children = children;
    this.statusName = statusName;
    this.statusColor = statusColor;

    if (itemType === 'task' && task) {
      this.tooltip = this.buildTooltip(task);

      // Build description with subtask count, time tracking, and list name
      const descParts: string[] = [];
      if (task.subtasks && task.subtasks.length > 0) {
        descParts.push(`${task.subtasks.length} subtask${task.subtasks.length > 1 ? 's' : ''}`);
      }
      if (task.time_spent && task.time_spent > 0) {
        descParts.push(this.formatDuration(task.time_spent));
      }
      if (!isSubtask && task.list?.name) {
        descParts.push(task.list.name);
      }
      this.description = descParts.join(' · ');

      this.contextValue = isTopPriority ? 'topPriorityTask' : (isSubtask ? 'subtask' : 'task');

      // Set icon based on priority and subtask status
      if (isTopPriority) {
        this.iconPath = new vscode.ThemeIcon('star-full', new vscode.ThemeColor('charts.yellow'));
      } else if (isSubtask) {
        this.iconPath = new vscode.ThemeIcon('debug-stackframe-dot', task.priority
          ? new vscode.ThemeColor(this.getPriorityColor(task.priority.priority))
          : undefined);
      } else if (task.priority) {
        this.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor(this.getPriorityColor(task.priority.priority)));
      } else {
        this.iconPath = new vscode.ThemeIcon('circle-outline');
      }

      // Make task clickable to show detail panel
      this.command = {
        command: 'clickup.showTaskDetail',
        title: 'Show Task Details',
        arguments: [this]
      };
    } else if (itemType === 'section') {
      if (sectionType === 'top-priority') {
        this.iconPath = new vscode.ThemeIcon('star-full', new vscode.ThemeColor('charts.yellow'));
        this.contextValue = 'topPrioritySection';
      } else {
        // Use a colored circle icon based on status color
        const colorMap: { [key: string]: string } = {
          '#87909e': 'charts.gray',
          '#3397dd': 'charts.blue',
          '#f9d900': 'charts.yellow',
          '#6fddff': 'charts.blue',
          '#5f55ee': 'charts.purple',
          '#ff7800': 'charts.orange',
          '#6bc950': 'charts.green',
          '#e50000': 'charts.red',
        };
        // Try to find a matching theme color, default to foreground
        let themeColor: vscode.ThemeColor | undefined;
        if (statusColor) {
          const lowerColor = statusColor.toLowerCase();
          if (colorMap[lowerColor]) {
            themeColor = new vscode.ThemeColor(colorMap[lowerColor]);
          } else if (lowerColor.includes('green') || lowerColor === '#6bc950') {
            themeColor = new vscode.ThemeColor('charts.green');
          } else if (lowerColor.includes('red') || lowerColor === '#e50000') {
            themeColor = new vscode.ThemeColor('charts.red');
          } else if (lowerColor.includes('blue')) {
            themeColor = new vscode.ThemeColor('charts.blue');
          } else if (lowerColor.includes('yellow') || lowerColor.includes('gold')) {
            themeColor = new vscode.ThemeColor('charts.yellow');
          }
        }
        this.iconPath = new vscode.ThemeIcon('circle-filled', themeColor);
        this.contextValue = 'statusSection';
      }
    } else if (itemType === 'placeholder') {
      this.iconPath = new vscode.ThemeIcon('arrow-down');
      this.description = '';
    } else if (itemType === 'error') {
      this.iconPath = new vscode.ThemeIcon('error');
    } else {
      this.iconPath = new vscode.ThemeIcon('info');
    }
  }

  private formatDuration(ms: number): string {
    const hours = Math.floor(ms / (1000 * 60 * 60));
    const minutes = Math.floor((ms % (1000 * 60 * 60)) / (1000 * 60));
    if (hours > 0) {
      return `${hours}h ${minutes}m`;
    }
    return `${minutes}m`;
  }

  private buildTooltip(task: ClickUpTask): string {
    const lines = [
      task.name,
      `Status: ${task.status.status}`,
      `List: ${task.list?.name || 'Unknown'}`
    ];

    if (task.priority) {
      lines.push(`Priority: ${task.priority.priority}`);
    }

    if (task.assignees.length > 0) {
      lines.push(`Assignees: ${task.assignees.map(a => a.username).join(', ')}`);
    }

    if (task.due_date) {
      lines.push(`Due: ${new Date(parseInt(task.due_date)).toLocaleDateString()}`);
    }

    if (task.subtasks && task.subtasks.length > 0) {
      lines.push(`Subtasks: ${task.subtasks.length}`);
    }

    if (task.time_spent && task.time_spent > 0) {
      lines.push(`Time Spent: ${this.formatDuration(task.time_spent)}`);
    }

    if (task.time_estimate && task.time_estimate > 0) {
      lines.push(`Time Estimate: ${this.formatDuration(task.time_estimate)}`);
    }

    if (task.tags && task.tags.length > 0) {
      lines.push(`Tags: ${task.tags.map(t => t.name).join(', ')}`);
    }

    return lines.join('\n');
  }

  private getPriorityColor(priority: string): string {
    switch (priority.toLowerCase()) {
      case 'urgent': return 'charts.red';
      case 'high': return 'charts.orange';
      case 'normal': return 'charts.blue';
      case 'low': return 'charts.gray';
      default: return 'foreground';
    }
  }
}
