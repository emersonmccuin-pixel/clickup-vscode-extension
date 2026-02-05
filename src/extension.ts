import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ClickUpApi } from './clickupApi';
import { TaskTreeProvider, TaskTreeItem } from './taskTreeProvider';
import { ProjectTreeProvider, ProjectTreeItem } from './projectTreeProvider';
import { FocusTreeProvider, FocusTreeItem } from './focusTreeProvider';
import { TaskDetailPanel } from './taskDetailPanel';
import { ProjectDetailPanel } from './projectDetailPanel';
import { BoardViewPanel } from './boardViewPanel';
import { WorkspaceMapping, ClickUpTimeEntry } from './types';

// Track active time entries
let activeTimeEntry: { taskId: string; teamId: string; startTime: number; taskName: string } | undefined;
let timerStatusBarItem: vscode.StatusBarItem;
let timerUpdateInterval: NodeJS.Timeout | undefined;

interface ClickUpConfig extends WorkspaceMapping {
  topPriorityTaskIds?: string[];
}

let api: ClickUpApi | undefined;
let taskTreeProvider: TaskTreeProvider;
let projectTreeProvider: ProjectTreeProvider;
let focusTreeProvider: FocusTreeProvider;
let extensionContext: vscode.ExtensionContext;

// Folder mappings: ClickUp project ID -> local folder path
interface FolderMappings {
  [clickupId: string]: string;
}

function getFolderMappings(): FolderMappings {
  return extensionContext.globalState.get<FolderMappings>('clickup.folderMappings', {});
}

async function saveFolderMapping(clickupId: string, folderPath: string): Promise<void> {
  const mappings = getFolderMappings();
  mappings[clickupId] = folderPath;
  await extensionContext.globalState.update('clickup.folderMappings', mappings);
}

async function removeFolderMapping(clickupId: string): Promise<void> {
  const mappings = getFolderMappings();
  delete mappings[clickupId];
  await extensionContext.globalState.update('clickup.folderMappings', mappings);
}

function getFolderForProject(clickupId: string): string | undefined {
  const mappings = getFolderMappings();
  return mappings[clickupId];
}

/**
 * Gets the path to link for "Open Folder" feature.
 * If opened via a .code-workspace file, returns that path.
 * Otherwise returns the first workspace folder path.
 */
function getWorkspacePathToLink(): string | undefined {
  // Check if we're in a workspace file (multi-root workspace)
  if (vscode.workspace.workspaceFile && vscode.workspace.workspaceFile.scheme === 'file') {
    return vscode.workspace.workspaceFile.fsPath;
  }
  // Fall back to first folder
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (workspaceFolders && workspaceFolders.length > 0) {
    return workspaceFolders[0].uri.fsPath;
  }
  return undefined;
}

function getClickupIdFromProjectItem(item: ProjectTreeItem): string | undefined {
  // For linked-header, use the nodeId directly
  if (item.nodeType === 'linked-header') {
    return item.nodeId;
  }

  // For list items, use the list ID
  if (item.nodeType === 'list') {
    return item.nodeId;
  }

  // For space items, use the space ID
  if (item.nodeType === 'space') {
    return item.nodeId;
  }

  return undefined;
}

export function activate(context: vscode.ExtensionContext) {
  console.log('=== ClickUp Workspace extension activating ===');

  // Store context for global state access
  extensionContext = context;
  console.log('[ClickUp] Context stored');

  // Initialize project tree view
  console.log('[ClickUp] Creating ProjectTreeProvider...');
  projectTreeProvider = new ProjectTreeProvider();
  console.log('[ClickUp] Registering clickupProjects tree view...');
  const projectTreeView = vscode.window.createTreeView('clickupProjects', {
    treeDataProvider: projectTreeProvider,
    dragAndDropController: projectTreeProvider
  });
  context.subscriptions.push(projectTreeView);
  console.log('[ClickUp] clickupProjects tree view registered');

  // Set up callback for list priority changes (from drag-drop)
  projectTreeProvider.setOnPriorityChanged(async (listId: string, priority: 'urgent' | 'high' | 'normal' | 'low' | null) => {
    if (!api) {
      throw new Error('API not initialized');
    }
    await api.updateListPriority(listId, priority);
  });

  // Initialize focus tree view (Today's Focus)
  console.log('[ClickUp] Creating FocusTreeProvider...');
  focusTreeProvider = new FocusTreeProvider();
  const focusTreeView = vscode.window.createTreeView('clickupFocus', {
    treeDataProvider: focusTreeProvider
  });
  context.subscriptions.push(focusTreeView);
  console.log('[ClickUp] clickupFocus tree view registered');

  // Load saved focus items
  const savedFocusItems = extensionContext.globalState.get<any[]>('clickup.focusItems', []);
  focusTreeProvider.setFocusItems(savedFocusItems);

  // Set up callback to save focus items when changed
  focusTreeProvider.setOnFocusChanged((items) => {
    extensionContext.globalState.update('clickup.focusItems', items);
  });

  // Set up callback when a focus list is selected
  focusTreeProvider.setOnListSelected((item) => {
    // Build mapping and trigger task view
    const mapping: WorkspaceMapping = {
      teamId: item.teamId,
      teamName: item.teamName,
      spaceId: item.spaceId,
      spaceName: item.spaceName,
      listId: item.listId,
      listName: item.listName
    };
    taskTreeProvider.setMapping(mapping);
    fetchAndSetStatuses(mapping);
    taskTreeProvider.refresh();
  });

  // Initialize task tree view with drag and drop
  console.log('[ClickUp] Creating TaskTreeProvider...');
  taskTreeProvider = new TaskTreeProvider();
  console.log('[ClickUp] Registering clickupTasks tree view...');
  const taskTreeView = vscode.window.createTreeView('clickupTasks', {
    treeDataProvider: taskTreeProvider,
    dragAndDropController: taskTreeProvider,
    canSelectMany: true
  });
  context.subscriptions.push(taskTreeView);
  console.log('[ClickUp] clickupTasks tree view registered');

  // Set up callback to save top priority changes
  taskTreeProvider.setOnTopPriorityChanged((ids) => {
    saveTopPriorityTaskIds(ids);
  });

  // Set up callback to handle task status changes (from drag-drop)
  taskTreeProvider.setOnStatusChanged(async (taskId: string, newStatus: string) => {
    if (!api) {
      throw new Error('API not initialized');
    }
    await api.updateTaskStatus(taskId, newStatus);
  });

  // When a project is selected, update tasks view
  projectTreeProvider.setOnProjectSelected(async (mapping) => {
    taskTreeProvider.setMapping(mapping);
    await fetchAndSetStatuses(mapping);
    taskTreeProvider.refresh();
  });

  // Try to initialize API from settings
  initializeApi();

  // Load workspace mapping if it exists
  loadWorkspaceConfig();

  // Register commands
  context.subscriptions.push(
    vscode.commands.registerCommand('clickup.refresh', () => {
      taskTreeProvider.refresh();
    }),

    vscode.commands.registerCommand('clickup.refreshProjects', () => {
      projectTreeProvider.refresh();
    }),

    vscode.commands.registerCommand('clickup.setApiToken', async () => {
      const token = await vscode.window.showInputBox({
        prompt: 'Enter your ClickUp Personal API Token',
        placeHolder: 'pk_...',
        password: true
      });

      if (token) {
        await vscode.workspace.getConfiguration('clickup').update('apiToken', token, vscode.ConfigurationTarget.Global);
        initializeApi();
        projectTreeProvider.refresh();
        taskTreeProvider.refresh();
        vscode.window.showInformationMessage('ClickUp API token saved!');
      }
    }),

    // Select a project to view its tasks (without linking)
    vscode.commands.registerCommand('clickup.selectProject', (item: ProjectTreeItem) => {
      projectTreeProvider.selectProject(item);
    }),

    // Link/set project as default for this folder
    vscode.commands.registerCommand('clickup.linkProject', async (item: ProjectTreeItem) => {
      const workspaceFolders = vscode.workspace.workspaceFolders;
      if (!workspaceFolders || workspaceFolders.length === 0) {
        vscode.window.showErrorMessage('No folder open to link');
        return;
      }

      // Check if there's already a linked project
      const currentMapping = projectTreeProvider.getCurrentMapping();
      if (currentMapping && (currentMapping.listId || currentMapping.spaceId)) {
        const currentName = currentMapping.listName || currentMapping.spaceName || currentMapping.teamName;
        const confirm = await vscode.window.showWarningMessage(
          `This folder is already linked to "${currentName}". Replace with "${item.label}"?`,
          { modal: true },
          'Replace'
        );
        if (confirm !== 'Replace') {
          return;
        }
      }

      // Build mapping from the selected item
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
      }

      try {
        await saveWorkspaceConfig(mapping);
        projectTreeProvider.setCurrentMapping(mapping);
        projectTreeProvider.refresh();
        taskTreeProvider.setMapping(mapping);
        await fetchAndSetStatuses(mapping);
        taskTreeProvider.refresh();

        // Save reverse mapping (ClickUp ID -> folder/workspace path) for "Open Folder" feature
        const clickupId = mapping.listId || mapping.spaceId;
        const workspacePath = getWorkspacePathToLink();
        if (clickupId && workspacePath) {
          await saveFolderMapping(clickupId, workspacePath);
        }

        const locationDesc = mapping.listName || mapping.spaceName || mapping.teamName;
        const isWorkspaceFile = workspacePath?.endsWith('.code-workspace');
        vscode.window.showInformationMessage(`Linked ${isWorkspaceFile ? 'workspace' : 'folder'} to: ${locationDesc}`);
      } catch (error: any) {
        vscode.window.showErrorMessage(`Failed to link: ${error.message}`);
      }
    }),

    vscode.commands.registerCommand('clickup.linkWorkspace', async () => {
      if (!api) {
        vscode.window.showErrorMessage('Please set your ClickUp API token first');
        return;
      }

      try {
        // Step 1: Select Team/Workspace
        const teams = await api.getTeams();
        const teamPick = await vscode.window.showQuickPick(
          teams.map(t => ({ label: t.name, id: t.id })),
          { placeHolder: 'Select a ClickUp Workspace' }
        );
        if (!teamPick) return;

        // Step 2: Select Space
        const spaces = await api.getSpaces(teamPick.id);
        const spacePick = await vscode.window.showQuickPick(
          [{ label: '(All spaces)', id: '' }, ...spaces.map(s => ({ label: s.name, id: s.id }))],
          { placeHolder: 'Select a Space (or all)' }
        );
        if (!spacePick) return;

        let mapping: WorkspaceMapping = {
          teamId: teamPick.id,
          teamName: teamPick.label
        };

        if (spacePick.id) {
          mapping.spaceId = spacePick.id;
          mapping.spaceName = spacePick.label;

          // Step 3: Optionally select List
          const lists = await api.getLists(spacePick.id);
          const listPick = await vscode.window.showQuickPick(
            [{ label: '(All lists in space)', id: '' }, ...lists.map(l => ({ label: l.name, id: l.id }))],
            { placeHolder: 'Select a List (or all in space)' }
          );
          if (!listPick) return;

          if (listPick.id) {
            mapping.listId = listPick.id;
            mapping.listName = listPick.label;
          }
        }

        // Save mapping to .vscode/clickup.json (preserve top priority)
        await saveWorkspaceConfig({ ...mapping });
        projectTreeProvider.setCurrentMapping(mapping);
        projectTreeProvider.refresh();
        taskTreeProvider.setMapping(mapping);
        await fetchAndSetStatuses(mapping);
        taskTreeProvider.refresh();

        // Save reverse mapping (ClickUp ID -> folder/workspace path) for "Open Folder" feature
        const clickupId = mapping.listId || mapping.spaceId;
        const workspacePath = getWorkspacePathToLink();
        if (clickupId && workspacePath) {
          await saveFolderMapping(clickupId, workspacePath);
        }

        const locationDesc = mapping.listName || mapping.spaceName || mapping.teamName;
        const isWorkspaceFile = workspacePath?.endsWith('.code-workspace');
        vscode.window.showInformationMessage(`${isWorkspaceFile ? 'Workspace file' : 'Workspace'} linked to: ${locationDesc}`);

      } catch (error: any) {
        vscode.window.showErrorMessage(`Error linking workspace: ${error.message}`);
      }
    }),

    // Context menu commands for top priority
    vscode.commands.registerCommand('clickup.addToTopPriority', (item: TaskTreeItem) => {
      if (item.taskId) {
        taskTreeProvider.addToTopPriority(item.taskId);
      }
    }),

    vscode.commands.registerCommand('clickup.removeFromTopPriority', (item: TaskTreeItem) => {
      if (item.taskId) {
        taskTreeProvider.removeFromTopPriority(item.taskId);
      }
    }),

    // Delete task(s)
    vscode.commands.registerCommand('clickup.deleteTask', async (item: TaskTreeItem, selectedItems?: TaskTreeItem[]) => {
      if (!api) {
        vscode.window.showErrorMessage('API not initialized');
        return;
      }

      // Handle multi-select
      const items = selectedItems && selectedItems.length > 1
        ? selectedItems.filter(i => i.itemType === 'task')
        : (item.itemType === 'task' ? [item] : []);

      if (items.length === 0) return;

      const taskNames = items.map(i => i.label).join(', ');
      const confirm = await vscode.window.showWarningMessage(
        `Delete ${items.length} task(s)? ${taskNames}`,
        { modal: true },
        'Delete'
      );

      if (confirm === 'Delete') {
        try {
          for (const taskItem of items) {
            await api.deleteTask(taskItem.taskId);
            // Remove from top priority if it was there
            taskTreeProvider.removeFromTopPriority(taskItem.taskId);
          }
          vscode.window.showInformationMessage(`Deleted ${items.length} task(s)`);
          taskTreeProvider.refresh();
        } catch (error: any) {
          vscode.window.showErrorMessage(`Failed to delete: ${error.message}`);
        }
      }
    }),

    // Mark task as complete
    vscode.commands.registerCommand('clickup.completeTask', async (item: TaskTreeItem, selectedItems?: TaskTreeItem[]) => {
      if (!api) {
        vscode.window.showErrorMessage('API not initialized');
        return;
      }

      // Handle multi-select
      const items = selectedItems && selectedItems.length > 1
        ? selectedItems.filter(i => i.itemType === 'task')
        : (item.itemType === 'task' ? [item] : []);

      if (items.length === 0) return;

      try {
        // Find the correct "closed" status - lists can override space statuses
        let closedStatus: string | undefined;
        let statuses: Array<{ status: string; type: string }> | undefined;

        // First, try to get statuses from the task's list (lists can have custom statuses)
        if (items[0]?.task?.list?.id) {
          try {
            const list = await api.getList(items[0].task.list.id);
            console.log('[ClickUp] completeTask: list override_statuses =', list.override_statuses);
            if (list.override_statuses && list.statuses) {
              statuses = list.statuses;
              console.log('[ClickUp] completeTask: using list statuses =', JSON.stringify(statuses));
            } else {
              // Fall back to space statuses
              const spaceId = list.space?.id;
              if (spaceId) {
                const space = await api.getSpace(spaceId);
                statuses = space.statuses;
                console.log('[ClickUp] completeTask: using space statuses =', JSON.stringify(statuses));
              }
            }
          } catch (e: any) {
            console.log('[ClickUp] completeTask: failed to get list/space', e.message);
          }
        }

        // Find the "closed" type status
        if (statuses) {
          const closed = statuses.find(s => s.type === 'closed');
          if (closed) {
            closedStatus = closed.status;
            console.log('[ClickUp] completeTask: found closed status =', closedStatus);
          }
        }

        // If still no closed status found, show error
        if (!closedStatus) {
          vscode.window.showErrorMessage('Could not determine completion status. Please complete the task in ClickUp directly.');
          return;
        }

        console.log('[ClickUp] completeTask: updating task with status =', closedStatus);
        for (const taskItem of items) {
          await api.updateTaskStatus(taskItem.taskId, closedStatus);
        }
        vscode.window.showInformationMessage(`Marked ${items.length} task(s) as complete`);
        taskTreeProvider.refresh();
      } catch (error: any) {
        console.log('[ClickUp] completeTask error:', error.response?.data || error.message);
        vscode.window.showErrorMessage(`Failed to complete: ${error.message}`);
      }
    }),

    // Create new task
    vscode.commands.registerCommand('clickup.createTask', async () => {
      if (!api) {
        vscode.window.showErrorMessage('Please set your ClickUp API token first');
        return;
      }

      const mapping = taskTreeProvider.getMapping();
      if (!mapping) {
        vscode.window.showErrorMessage('Please select a project first');
        return;
      }

      // Need a list ID to create a task
      let listId = mapping.listId;

      // If no list selected, ask user to pick one
      if (!listId && mapping.spaceId) {
        const lists = await api.getLists(mapping.spaceId);
        const listPick = await vscode.window.showQuickPick(
          lists.map(l => ({ label: l.name, id: l.id })),
          { placeHolder: 'Select a list for the new task' }
        );
        if (!listPick) return;
        listId = listPick.id;
      }

      if (!listId) {
        vscode.window.showErrorMessage('Cannot create task: no list selected');
        return;
      }

      const name = await vscode.window.showInputBox({
        prompt: 'Task name',
        placeHolder: 'Enter task name...'
      });

      if (!name) return;

      const description = await vscode.window.showInputBox({
        prompt: 'Task description (optional)',
        placeHolder: 'Enter description...'
      });

      try {
        const task = await api.createTask(listId, name, description);
        vscode.window.showInformationMessage(`Created task: ${task.name}`);
        taskTreeProvider.refresh();
      } catch (error: any) {
        vscode.window.showErrorMessage(`Failed to create task: ${error.message}`);
      }
    }),

    // Show task detail panel
    vscode.commands.registerCommand('clickup.showTaskDetail', async (item: TaskTreeItem) => {
      if (!api || !item.task) {
        return;
      }

      try {
        // Fetch full task details (includes description)
        const fullTask = await api.getTask(item.taskId);
        const mapping = taskTreeProvider.getMapping();
        TaskDetailPanel.createOrShow(fullTask, api, () => {
          taskTreeProvider.refresh();
        }, mapping?.spaceId);
      } catch (error: any) {
        vscode.window.showErrorMessage(`Failed to load task: ${error.message}`);
      }
    }),

    // Show project detail panel
    vscode.commands.registerCommand('clickup.showProjectDetail', async (item: ProjectTreeItem) => {
      if (!api) {
        vscode.window.showErrorMessage('API not initialized');
        return;
      }

      // Get list ID based on item type
      let listId: string | undefined;
      if (item.nodeType === 'list') {
        listId = item.nodeId;
      } else if (item.nodeType === 'linked-header') {
        listId = item.nodeId;
      }

      if (!listId) {
        vscode.window.showErrorMessage('Can only view details for lists');
        return;
      }

      try {
        const list = await api.getList(listId);
        ProjectDetailPanel.createOrShow(list, api, () => {
          projectTreeProvider.refresh();
        });
      } catch (error: any) {
        vscode.window.showErrorMessage(`Failed to load project: ${error.message}`);
      }
    }),

    // Unlink project from folder
    vscode.commands.registerCommand('clickup.unlinkProject', async () => {
      const currentMapping = projectTreeProvider.getCurrentMapping();
      if (!currentMapping) {
        vscode.window.showInformationMessage('No project is linked to this folder');
        return;
      }

      const linkedName = currentMapping.listName || currentMapping.spaceName || 'this project';
      const confirm = await vscode.window.showWarningMessage(
        `Unlink "${linkedName}" from this folder?`,
        { modal: true },
        'Unlink'
      );

      if (confirm === 'Unlink') {
        try {
          // Remove reverse mapping before clearing config
          const clickupId = currentMapping.listId || currentMapping.spaceId;
          if (clickupId) {
            await removeFolderMapping(clickupId);
          }

          await clearWorkspaceConfig();
          projectTreeProvider.setCurrentMapping(undefined);
          taskTreeProvider.setMapping(undefined);
          taskTreeProvider.setTopPriorityTaskIds([]);
          projectTreeProvider.refresh();
          taskTreeProvider.refresh();
          vscode.window.showInformationMessage('Project unlinked from folder');
        } catch (error: any) {
          vscode.window.showErrorMessage(`Failed to unlink: ${error.message}`);
        }
      }
    }),

    // Create new list (project)
    vscode.commands.registerCommand('clickup.createProject', async () => {
      if (!api) {
        vscode.window.showErrorMessage('Please set your ClickUp API token first');
        return;
      }

      try {
        // Step 1: Select Team
        const teams = await api.getTeams();
        const teamPick = await vscode.window.showQuickPick(
          teams.map(t => ({ label: t.name, id: t.id })),
          { placeHolder: 'Select a Workspace' }
        );
        if (!teamPick) return;

        // Step 2: Select Space
        const spaces = await api.getSpaces(teamPick.id);
        const spacePick = await vscode.window.showQuickPick(
          spaces.map(s => ({ label: s.name, id: s.id })),
          { placeHolder: 'Select a Space for the new list' }
        );
        if (!spacePick) return;

        // Step 3: Enter list name
        const name = await vscode.window.showInputBox({
          prompt: 'List name',
          placeHolder: 'Enter new list name...'
        });
        if (!name) return;

        const list = await api.createList(spacePick.id, name);
        vscode.window.showInformationMessage(`Created list: ${list.name}`);
        projectTreeProvider.refresh();
      } catch (error: any) {
        vscode.window.showErrorMessage(`Failed to create list: ${error.message}`);
      }
    }),

    // Archive project (list)
    vscode.commands.registerCommand('clickup.archiveProject', async (item: ProjectTreeItem) => {
      if (!api) {
        vscode.window.showErrorMessage('API not initialized');
        return;
      }

      if (item.nodeType !== 'list') {
        vscode.window.showErrorMessage('Can only archive lists');
        return;
      }

      const confirm = await vscode.window.showWarningMessage(
        `Archive "${item.label}"? It will be moved to the Archived section.`,
        { modal: true },
        'Archive'
      );

      if (confirm === 'Archive') {
        try {
          await api.archiveList(item.nodeId);

          // If this was the linked project, unlink it
          const currentMapping = projectTreeProvider.getCurrentMapping();
          if (currentMapping?.listId === item.nodeId) {
            await clearWorkspaceConfig();
            projectTreeProvider.setCurrentMapping(undefined);
            taskTreeProvider.setMapping(undefined);
            taskTreeProvider.setTopPriorityTaskIds([]);
          }

          vscode.window.showInformationMessage(`Archived: ${item.label}`);
          projectTreeProvider.refresh();
          taskTreeProvider.refresh();
        } catch (error: any) {
          vscode.window.showErrorMessage(`Failed to archive: ${error.message}`);
        }
      }
    }),

    // Unarchive project (list)
    vscode.commands.registerCommand('clickup.unarchiveProject', async (item: ProjectTreeItem) => {
      if (!api) {
        vscode.window.showErrorMessage('API not initialized');
        return;
      }

      if (item.nodeType !== 'list') {
        vscode.window.showErrorMessage('Can only unarchive lists');
        return;
      }

      try {
        await api.unarchiveList(item.nodeId);
        vscode.window.showInformationMessage(`Restored: ${item.label}`);
        projectTreeProvider.refresh();
      } catch (error: any) {
        vscode.window.showErrorMessage(`Failed to restore: ${error.message}`);
      }
    }),

    // Collapse all projects
    vscode.commands.registerCommand('clickup.collapseAllProjects', () => {
      vscode.commands.executeCommand('workbench.actions.treeView.clickupProjects.collapseAll');
    }),

    // Search tasks
    vscode.commands.registerCommand('clickup.searchTasks', async () => {
      const query = await vscode.window.showInputBox({
        prompt: 'Search tasks',
        placeHolder: 'Enter search term...',
        value: taskTreeProvider.getSearchFilter()
      });

      if (query !== undefined) {
        taskTreeProvider.setSearchFilter(query);
      }
    }),

    // Clear search
    vscode.commands.registerCommand('clickup.clearSearch', () => {
      taskTreeProvider.setSearchFilter('');
    }),

    // Open board view
    vscode.commands.registerCommand('clickup.openBoardView', () => {
      if (!api) {
        vscode.window.showErrorMessage('Please set your ClickUp API token first');
        return;
      }

      const mapping = taskTreeProvider.getMapping();
      if (!mapping) {
        vscode.window.showErrorMessage('Please select a project first');
        return;
      }

      BoardViewPanel.createOrShow(api, mapping, () => {
        taskTreeProvider.refresh();
      });
    }),

    // Start timer
    vscode.commands.registerCommand('clickup.startTimer', async (item: TaskTreeItem) => {
      if (!api || !item.taskId) {
        vscode.window.showErrorMessage('Cannot start timer');
        return;
      }

      const mapping = projectTreeProvider.getCurrentMapping();
      if (!mapping?.teamId) {
        vscode.window.showErrorMessage('No workspace linked. Please link a ClickUp project first.');
        return;
      }

      if (activeTimeEntry) {
        const confirm = await vscode.window.showWarningMessage(
          'A timer is already running. Stop it and start a new one?',
          'Yes', 'No'
        );
        if (confirm !== 'Yes') return;

        // Stop the existing timer
        await stopCurrentTimer();
      }

      try {
        // Fetch fresh task details to get the task's actual team_id
        const taskDetails = await api.getTask(item.taskId) as any;
        const taskTeamId = taskDetails?.team_id || mapping.teamId;
        const taskName = taskDetails?.name || item.task?.name || 'Task';

        console.log(`Starting timer - Task: "${taskName}" in team: ${taskTeamId}`);
        await api.startTimeTracking(taskTeamId, item.taskId);
        activeTimeEntry = {
          taskId: item.taskId,
          teamId: taskTeamId,
          startTime: Date.now(),
          taskName
        };

        updateTimerStatusBar(taskName);
        vscode.window.showInformationMessage(`Timer started for: ${taskName}`);
      } catch (error: any) {
        const listName = item.task?.list?.name || 'Unknown list';
        console.error(`Timer failed - Task: "${item.task?.name}" in List: "${listName}" (${item.task?.list?.id})`);
        vscode.window.showErrorMessage(`Failed to start timer: ${error.message}`);
      }
    }),

    // Stop timer
    vscode.commands.registerCommand('clickup.stopTimer', async () => {
      if (!activeTimeEntry) {
        vscode.window.showInformationMessage('No timer is running');
        return;
      }

      await stopCurrentTimer();
      vscode.window.showInformationMessage('Timer stopped');
    }),

    // Log time manually
    vscode.commands.registerCommand('clickup.logTime', async (item: TaskTreeItem) => {
      if (!api || !item.taskId) {
        vscode.window.showErrorMessage('Cannot log time');
        return;
      }

      const timeStr = await vscode.window.showInputBox({
        prompt: 'Enter time spent (e.g., "1h 30m", "45m", "2h")',
        placeHolder: '1h 30m'
      });

      if (!timeStr) return;

      const duration = parseTimeString(timeStr);
      if (!duration) {
        vscode.window.showErrorMessage('Invalid time format. Use formats like "1h 30m", "45m", "2h"');
        return;
      }

      try {
        await api.addTimeEntry(item.taskId, duration);
        vscode.window.showInformationMessage(`Logged ${timeStr} to: ${item.task?.name || item.taskId}`);
        taskTreeProvider.refresh();
      } catch (error: any) {
        vscode.window.showErrorMessage(`Failed to log time: ${error.message}`);
      }
    }),

    // Link Jira ticket
    vscode.commands.registerCommand('clickup.linkJiraTicket', async (item: TaskTreeItem) => {
      if (!api || !item.taskId || !item.task) {
        vscode.window.showErrorMessage('Cannot link Jira ticket');
        return;
      }

      const jiraTicket = await vscode.window.showInputBox({
        prompt: 'Enter Jira ticket ID (e.g., NT-1234)',
        placeHolder: 'NT-1234'
      });

      if (!jiraTicket) return;

      // Add Jira reference to task description
      const currentDesc = item.task.description || '';
      const jiraPattern = /JIRA:\s*[\w-]+/i;
      let newDesc: string;

      if (jiraPattern.test(currentDesc)) {
        newDesc = currentDesc.replace(jiraPattern, `JIRA: ${jiraTicket}`);
      } else {
        newDesc = currentDesc ? `${currentDesc}\n\nJIRA: ${jiraTicket}` : `JIRA: ${jiraTicket}`;
      }

      try {
        await api.updateTask(item.taskId, { description: newDesc });
        vscode.window.showInformationMessage(`Linked to Jira: ${jiraTicket}`);
        taskTreeProvider.refresh();
      } catch (error: any) {
        vscode.window.showErrorMessage(`Failed to link Jira ticket: ${error.message}`);
      }
    }),

    // Open Jira ticket
    vscode.commands.registerCommand('clickup.openJiraTicket', async (item: TaskTreeItem) => {
      if (!item.task?.description) {
        vscode.window.showInformationMessage('No Jira ticket linked to this task');
        return;
      }

      const jiraMatch = item.task.description.match(/JIRA:\s*([\w-]+)/i);
      if (!jiraMatch) {
        vscode.window.showInformationMessage('No Jira ticket found in task description');
        return;
      }

      const jiraTicket = jiraMatch[1];
      // Default to Atlassian URL pattern - user can configure this
      const jiraUrl = `https://haasalert.atlassian.net/browse/${jiraTicket}`;
      vscode.env.openExternal(vscode.Uri.parse(jiraUrl));
    }),

    // Open linked folder/workspace (same window)
    vscode.commands.registerCommand('clickup.openFolder', async (item: ProjectTreeItem) => {
      const clickupId = getClickupIdFromProjectItem(item);
      if (!clickupId) {
        vscode.window.showErrorMessage('Cannot determine project ID');
        return;
      }

      const linkedPath = getFolderForProject(clickupId);
      if (!linkedPath) {
        vscode.window.showInformationMessage(
          `No folder linked to "${item.label}". Link a folder first by opening it and using "Set as Default for This Folder".`
        );
        return;
      }

      // Check if path exists
      if (!fs.existsSync(linkedPath)) {
        const pathType = linkedPath.endsWith('.code-workspace') ? 'workspace file' : 'folder';
        vscode.window.showErrorMessage(`Linked ${pathType} no longer exists: ${linkedPath}`);
        return;
      }

      const pathUri = vscode.Uri.file(linkedPath);
      vscode.commands.executeCommand('vscode.openFolder', pathUri, { forceNewWindow: false });
    }),

    // Open linked folder/workspace (new window)
    vscode.commands.registerCommand('clickup.openFolderNewWindow', async (item: ProjectTreeItem) => {
      const clickupId = getClickupIdFromProjectItem(item);
      if (!clickupId) {
        vscode.window.showErrorMessage('Cannot determine project ID');
        return;
      }

      const linkedPath = getFolderForProject(clickupId);
      if (!linkedPath) {
        vscode.window.showInformationMessage(
          `No folder linked to "${item.label}". Link a folder first by opening it and using "Set as Default for This Folder".`
        );
        return;
      }

      // Check if path exists
      if (!fs.existsSync(linkedPath)) {
        const pathType = linkedPath.endsWith('.code-workspace') ? 'workspace file' : 'folder';
        vscode.window.showErrorMessage(`Linked ${pathType} no longer exists: ${linkedPath}`);
        return;
      }

      const pathUri = vscode.Uri.file(linkedPath);
      vscode.commands.executeCommand('vscode.openFolder', pathUri, { forceNewWindow: true });
    }),

    // Add to Today's Focus
    vscode.commands.registerCommand('clickup.addToFocus', (item: ProjectTreeItem) => {
      if (item.nodeType !== 'list' || !item.node || item.node.type !== 'list') {
        vscode.window.showErrorMessage('Can only add lists to focus');
        return;
      }

      const listNode = item.node as { type: 'list'; id: string; name: string; spaceId: string; spaceName: string; teamId: string; teamName: string; taskCount: number };
      focusTreeProvider.addToFocus({
        listId: listNode.id,
        listName: listNode.name,
        spaceId: listNode.spaceId,
        spaceName: listNode.spaceName,
        teamId: listNode.teamId,
        teamName: listNode.teamName,
        taskCount: listNode.taskCount
      });
      vscode.window.showInformationMessage(`Added "${listNode.name}" to Today's Focus`);
    }),

    // Remove from Today's Focus
    vscode.commands.registerCommand('clickup.removeFromFocus', (item: FocusTreeItem) => {
      if (item.focusItem) {
        focusTreeProvider.removeFromFocus(item.focusItem.listId);
      }
    }),

    // Clear all focus items
    vscode.commands.registerCommand('clickup.clearFocus', async () => {
      const items = focusTreeProvider.getFocusItems();
      if (items.length === 0) {
        vscode.window.showInformationMessage('No items in focus');
        return;
      }

      const confirm = await vscode.window.showWarningMessage(
        `Clear all ${items.length} items from Today's Focus?`,
        'Clear All', 'Cancel'
      );

      if (confirm === 'Clear All') {
        focusTreeProvider.clearFocus();
        vscode.window.showInformationMessage('Cleared Today\'s Focus');
      }
    }),

    // Refresh focus view
    vscode.commands.registerCommand('clickup.refreshFocus', () => {
      focusTreeProvider.refresh();
    }),

    // Select a focus list to view its tasks
    vscode.commands.registerCommand('clickup.selectFocusList', async (item: FocusTreeItem) => {
      if (!item.focusItem) return;

      const mapping: WorkspaceMapping = {
        teamId: item.focusItem.teamId,
        teamName: item.focusItem.teamName,
        spaceId: item.focusItem.spaceId,
        spaceName: item.focusItem.spaceName,
        listId: item.focusItem.listId,
        listName: item.focusItem.listName
      };

      taskTreeProvider.setMapping(mapping);
      await fetchAndSetStatuses(mapping);
      taskTreeProvider.refresh();
    }),

    // Watch for configuration changes
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('clickup.apiToken')) {
        initializeApi();
        projectTreeProvider.refresh();
        taskTreeProvider.refresh();
      }
    }),

    // Watch for workspace folder changes
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      loadWorkspaceConfig();
      projectTreeProvider.refresh();
      taskTreeProvider.refresh();
    })
  );
}

function initializeApi() {
  const token = vscode.workspace.getConfiguration('clickup').get<string>('apiToken');
  console.log('[ClickUp] initializeApi called, token exists:', !!token, 'starts with pk_:', token?.startsWith('pk_'));

  if (token && token.startsWith('pk_')) {
    api = new ClickUpApi(token);
    projectTreeProvider.setApi(api);
    taskTreeProvider.setApi(api);
    focusTreeProvider.setApi(api);
    console.log('[ClickUp] API initialized successfully');
  } else {
    api = undefined;
    console.log('[ClickUp] API NOT initialized - token missing or invalid format');
  }
}

function getClickUpConfigPath(): string | undefined {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    return undefined;
  }

  return path.join(workspaceFolders[0].uri.fsPath, '.vscode', 'clickup.json');
}

async function loadWorkspaceConfig() {
  const configPath = getClickUpConfigPath();
  if (!configPath) {
    projectTreeProvider.setCurrentMapping(undefined);
    taskTreeProvider.setMapping(undefined);
    taskTreeProvider.setTopPriorityTaskIds([]);
    taskTreeProvider.setStatuses([]);
    return;
  }

  try {
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, 'utf8');
      const config = JSON.parse(content) as ClickUpConfig;

      // Set mapping on both providers
      projectTreeProvider.setCurrentMapping(config);
      taskTreeProvider.setMapping(config);

      // Set top priority task IDs
      taskTreeProvider.setTopPriorityTaskIds(config.topPriorityTaskIds || []);

      // Fetch statuses for the mapping
      await fetchAndSetStatuses(config);
    } else {
      projectTreeProvider.setCurrentMapping(undefined);
      taskTreeProvider.setMapping(undefined);
      taskTreeProvider.setTopPriorityTaskIds([]);
      taskTreeProvider.setStatuses([]);
    }
  } catch (error) {
    console.error('Error loading clickup.json:', error);
    projectTreeProvider.setCurrentMapping(undefined);
    taskTreeProvider.setMapping(undefined);
    taskTreeProvider.setTopPriorityTaskIds([]);
    taskTreeProvider.setStatuses([]);
  }
}

async function saveWorkspaceConfig(mapping: WorkspaceMapping): Promise<void> {
  const configPath = getClickUpConfigPath();
  if (!configPath) {
    throw new Error('No workspace folder open');
  }

  const vscodePath = path.dirname(configPath);

  // Create .vscode folder if it doesn't exist
  if (!fs.existsSync(vscodePath)) {
    fs.mkdirSync(vscodePath, { recursive: true });
  }

  // Load existing config to preserve top priority
  let existingConfig: ClickUpConfig = {};
  if (fs.existsSync(configPath)) {
    try {
      existingConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      // Ignore parse errors
    }
  }

  const config: ClickUpConfig = {
    ...mapping,
    topPriorityTaskIds: existingConfig.topPriorityTaskIds || []
  };

  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}

function saveTopPriorityTaskIds(ids: string[]): void {
  const configPath = getClickUpConfigPath();
  if (!configPath || !fs.existsSync(configPath)) {
    return;
  }

  try {
    const content = fs.readFileSync(configPath, 'utf8');
    const config = JSON.parse(content) as ClickUpConfig;
    config.topPriorityTaskIds = ids;
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  } catch (error) {
    console.error('Error saving top priority task IDs:', error);
  }
}

async function clearWorkspaceConfig(): Promise<void> {
  const configPath = getClickUpConfigPath();
  if (!configPath) {
    throw new Error('No workspace folder open');
  }

  if (fs.existsSync(configPath)) {
    fs.unlinkSync(configPath);
  }
}

// Fetch statuses for the current mapping (from List or Space)
async function fetchAndSetStatuses(mapping: WorkspaceMapping | undefined): Promise<void> {
  if (!api || !mapping) {
    taskTreeProvider.setStatuses([]);
    return;
  }

  try {
    let statuses: Array<{ status: string; type: string; color: string }> = [];

    // If we have a list, check if it overrides statuses
    if (mapping.listId) {
      const list = await api.getList(mapping.listId);
      if (list.override_statuses && list.statuses) {
        statuses = list.statuses;
      } else if (list.space?.id) {
        // Fall back to space statuses
        const space = await api.getSpace(list.space.id);
        statuses = space.statuses || [];
      }
    } else if (mapping.spaceId) {
      // Get statuses from space
      const space = await api.getSpace(mapping.spaceId);
      statuses = space.statuses || [];
    }

    taskTreeProvider.setStatuses(statuses);
  } catch (error) {
    console.error('Error fetching statuses:', error);
    taskTreeProvider.setStatuses([]);
  }
}

// Timer helper functions
function parseTimeString(timeStr: string): number | null {
  const hourMatch = timeStr.match(/(\d+)\s*h/i);
  const minMatch = timeStr.match(/(\d+)\s*m/i);

  let totalMs = 0;

  if (hourMatch) {
    totalMs += parseInt(hourMatch[1]) * 60 * 60 * 1000;
  }

  if (minMatch) {
    totalMs += parseInt(minMatch[1]) * 60 * 1000;
  }

  // If no pattern matched, try to parse as minutes
  if (!hourMatch && !minMatch) {
    const numOnly = parseInt(timeStr);
    if (!isNaN(numOnly)) {
      totalMs = numOnly * 60 * 1000; // Treat as minutes
    }
  }

  return totalMs > 0 ? totalMs : null;
}

async function stopCurrentTimer(): Promise<void> {
  if (!activeTimeEntry || !api) return;

  // Calculate elapsed time for the message
  const elapsed = Date.now() - activeTimeEntry.startTime;
  const totalMinutes = Math.floor(elapsed / (1000 * 60));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  const timeStr = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
  const taskName = activeTimeEntry.taskName;

  try {
    await api.stopTimeTracking(activeTimeEntry.teamId);
    vscode.window.showInformationMessage(`Timer stopped: ${taskName} (${timeStr})`);
  } catch (error) {
    console.error('Error stopping timer:', error);
  }

  // Clean up interval
  if (timerUpdateInterval) {
    clearInterval(timerUpdateInterval);
    timerUpdateInterval = undefined;
  }

  activeTimeEntry = undefined;
  if (timerStatusBarItem) {
    timerStatusBarItem.hide();
  }
}

function updateTimerStatusBar(taskName: string): void {
  // Clear any existing interval
  if (timerUpdateInterval) {
    clearInterval(timerUpdateInterval);
    timerUpdateInterval = undefined;
  }

  if (!timerStatusBarItem) {
    timerStatusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    timerStatusBarItem.command = 'clickup.stopTimer';
  }

  // Format elapsed time
  const formatElapsed = (): string => {
    if (!activeTimeEntry) return '0m';
    const elapsed = Date.now() - activeTimeEntry.startTime;
    const totalSeconds = Math.floor(elapsed / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    } else {
      return `${seconds}s`;
    }
  };

  // Truncate task name if too long
  const displayName = taskName.length > 25 ? taskName.substring(0, 22) + '...' : taskName;

  // Show immediately with 0s
  timerStatusBarItem.text = `$(clock) ${displayName} - ${formatElapsed()}`;
  timerStatusBarItem.tooltip = `Timer running: ${taskName}\nClick to stop`;
  timerStatusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  timerStatusBarItem.show();

  // Update timer display every 10 seconds
  timerUpdateInterval = setInterval(() => {
    if (!activeTimeEntry) {
      if (timerUpdateInterval) {
        clearInterval(timerUpdateInterval);
        timerUpdateInterval = undefined;
      }
      return;
    }
    timerStatusBarItem.text = `$(clock) ${displayName} - ${formatElapsed()}`;
  }, 10000);
}

export function deactivate() {
  // Stop any running timer
  if (activeTimeEntry) {
    stopCurrentTimer();
  }
}
