import axios, { AxiosInstance } from 'axios';
import { ClickUpTask, ClickUpList, ClickUpSpace, ClickUpTeam, ClickUpTimeEntry } from './types';

export class ClickUpApi {
  private client: AxiosInstance;

  constructor(apiToken: string) {
    this.client = axios.create({
      baseURL: 'https://api.clickup.com/api/v2',
      headers: {
        'Authorization': apiToken,
        'Content-Type': 'application/json'
      }
    });
  }

  async getUser(): Promise<{ id: number; username: string; email: string }> {
    const response = await this.client.get('/user');
    return response.data.user;
  }

  async getTeams(): Promise<ClickUpTeam[]> {
    const response = await this.client.get('/team');
    return response.data.teams;
  }

  async getSpaces(teamId: string): Promise<ClickUpSpace[]> {
    const response = await this.client.get(`/team/${teamId}/space`, {
      params: { archived: false }
    });
    return response.data.spaces;
  }

  async getLists(spaceId: string): Promise<ClickUpList[]> {
    const response = await this.client.get(`/space/${spaceId}/list`, {
      params: { archived: false }
    });
    return response.data.lists;
  }

  async getTasksInList(listId: string): Promise<ClickUpTask[]> {
    const response = await this.client.get(`/list/${listId}/task`, {
      params: {
        archived: false,
        subtasks: true,
        include_closed: false
      }
    });
    return response.data.tasks;
  }

  async getTasksInSpace(spaceId: string): Promise<ClickUpTask[]> {
    // Get all lists in space, then get tasks from each
    const lists = await this.getLists(spaceId);
    const allTasks: ClickUpTask[] = [];

    for (const list of lists) {
      const tasks = await this.getTasksInList(list.id);
      allTasks.push(...tasks);
    }

    return allTasks;
  }

  async getTasksInTeam(teamId: string): Promise<ClickUpTask[]> {
    // Use the team tasks endpoint for open tasks
    const response = await this.client.get(`/team/${teamId}/task`, {
      params: {
        archived: false,
        include_closed: false,
        subtasks: true,
        page: 0
      }
    });
    return response.data.tasks;
  }

  async createTask(listId: string, name: string, description?: string): Promise<ClickUpTask> {
    const response = await this.client.post(`/list/${listId}/task`, {
      name,
      description: description || ''
    });
    return response.data;
  }

  async createSubtask(listId: string, parentTaskId: string, name: string): Promise<ClickUpTask> {
    const response = await this.client.post(`/list/${listId}/task`, {
      name,
      parent: parentTaskId
    });
    return response.data;
  }

  async deleteTask(taskId: string): Promise<void> {
    await this.client.delete(`/task/${taskId}`);
  }

  async updateTaskStatus(taskId: string, status: string): Promise<ClickUpTask> {
    const response = await this.client.put(`/task/${taskId}`, {
      status
    });
    return response.data;
  }

  async updateTask(taskId: string, updates: { name?: string; description?: string; status?: string }): Promise<ClickUpTask> {
    const response = await this.client.put(`/task/${taskId}`, updates);
    return response.data;
  }

  async getTask(taskId: string): Promise<ClickUpTask> {
    const response = await this.client.get(`/task/${taskId}`, {
      params: { include_subtasks: true }
    });
    return response.data;
  }

  async getList(listId: string): Promise<ClickUpList> {
    const response = await this.client.get(`/list/${listId}`);
    return response.data;
  }

  async createList(spaceId: string, name: string): Promise<ClickUpList> {
    const response = await this.client.post(`/space/${spaceId}/list`, {
      name
    });
    return response.data;
  }

  async updateList(listId: string, updates: { name?: string; status?: string; priority?: number | null }): Promise<ClickUpList> {
    const response = await this.client.put(`/list/${listId}`, updates);
    return response.data;
  }

  async updateListPriority(listId: string, priority: 'urgent' | 'high' | 'normal' | 'low' | null): Promise<ClickUpList> {
    // ClickUp API uses numeric priority: 1=urgent, 2=high, 3=normal, 4=low, null=none
    const priorityMap: { [key: string]: number | null } = {
      'urgent': 1,
      'high': 2,
      'normal': 3,
      'low': 4
    };
    const priorityValue = priority ? priorityMap[priority] : null;
    const response = await this.client.put(`/list/${listId}`, { priority: priorityValue });
    return response.data;
  }

  async archiveList(listId: string): Promise<ClickUpList> {
    // Archive list by setting archived: true
    const response = await this.client.put(`/list/${listId}`, { archived: true });
    return response.data;
  }

  async unarchiveList(listId: string): Promise<ClickUpList> {
    // Unarchive list by setting archived: false
    const response = await this.client.put(`/list/${listId}`, { archived: false });
    return response.data;
  }

  async getArchivedLists(spaceId: string): Promise<ClickUpList[]> {
    const response = await this.client.get(`/space/${spaceId}/list`, {
      params: { archived: true }
    });
    return response.data.lists;
  }

  // Get space details (for status list)
  async getSpace(spaceId: string): Promise<ClickUpSpace> {
    const response = await this.client.get(`/space/${spaceId}`);
    return response.data;
  }

  // Time tracking methods
  async getTimeEntries(taskId: string): Promise<ClickUpTimeEntry[]> {
    const response = await this.client.get(`/task/${taskId}/time`);
    return response.data.data || [];
  }

  async startTimeTracking(teamId: string, taskId: string): Promise<ClickUpTimeEntry> {
    try {
      // ClickUp API v2: Start a timer for the authenticated user
      // The task ID is passed as 'tid' in the request body
      console.log('Starting timer for task:', taskId, 'in team:', teamId);
      const response = await this.client.post(`/team/${teamId}/time_entries/start`, {
        tid: taskId,
        description: ''
      });
      console.log('Start timer response:', JSON.stringify(response.data));
      return response.data.data;
    } catch (error: any) {
      // Log the full error response for debugging
      if (error.response) {
        console.error('ClickUp API Error:', {
          status: error.response.status,
          statusText: error.response.statusText,
          data: JSON.stringify(error.response.data),
          url: `/team/${teamId}/time_entries/start`,
          body: { tid: taskId }
        });
        const errMsg = error.response.data?.err || error.response.data?.error || error.response.data?.message || error.message;
        const ecode = error.response.data?.ECODE;
        if (ecode === 'TIMEENTRY_053') {
          throw new Error('No access to time tracking for this task. Check if time tracking is enabled for this Space.');
        }
        throw new Error(errMsg);
      }
      throw error;
    }
  }

  async stopTimeTracking(teamId: string): Promise<ClickUpTimeEntry | null> {
    try {
      const response = await this.client.post(`/team/${teamId}/time_entries/stop`);
      console.log('Stop timer response:', JSON.stringify(response.data));
      return response.data.data;
    } catch (error: any) {
      if (error.response) {
        console.error('ClickUp Stop Timer Error:', {
          status: error.response.status,
          data: JSON.stringify(error.response.data)
        });
        // Don't throw - timer might not exist on ClickUp's side
        return null;
      }
      throw error;
    }
  }

  async addTimeEntry(taskId: string, duration: number, description?: string): Promise<ClickUpTimeEntry> {
    const response = await this.client.post(`/task/${taskId}/time`, {
      time: duration,
      start: Date.now() - duration,
      end: Date.now()
    });
    return response.data;
  }

  async deleteTimeEntry(taskId: string, entryId: string): Promise<void> {
    await this.client.delete(`/task/${taskId}/time/${entryId}`);
  }

  // Get running time entry for current user
  async getRunningTimeEntry(teamId: string): Promise<ClickUpTimeEntry | null> {
    try {
      const response = await this.client.get(`/team/${teamId}/time_entries/current`);
      return response.data.data || null;
    } catch {
      return null;
    }
  }
}
