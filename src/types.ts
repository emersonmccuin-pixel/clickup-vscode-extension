export interface ClickUpTask {
  id: string;
  name: string;
  description?: string;
  status: {
    status: string;
    type: string;
    color: string;
  };
  priority?: {
    id: string;
    priority: string;
    color: string;
  };
  assignees: Array<{
    id: number;
    username: string;
    email: string;
    initials: string;
  }>;
  due_date?: string;
  date_created?: string;
  url: string;
  list: {
    id: string;
    name: string;
  };
  // Subtask support
  parent?: string; // Parent task ID if this is a subtask
  subtasks?: ClickUpTask[];
  // Time tracking
  time_estimate?: number; // In milliseconds
  time_spent?: number; // In milliseconds
  // Custom fields (for Jira linking)
  custom_fields?: Array<{
    id: string;
    name: string;
    type: string;
    value?: any;
  }>;
  // Tags
  tags?: Array<{
    name: string;
    tag_fg: string;
    tag_bg: string;
  }>;
}

export interface ClickUpList {
  id: string;
  name: string;
  task_count: number;
  status?: {
    status: string;
    color: string;
    hide_label: boolean;
  };
  priority?: {
    id: string;
    priority: string;
    color: string;
  };
  space: {
    id: string;
    name: string;
  };
  folder?: {
    id: string;
    name: string;
  };
  archived?: boolean;
  content?: string; // List description
  // List can override space statuses
  override_statuses?: boolean;
  statuses?: Array<{
    status: string;
    type: string;
    color: string;
  }>;
}

export interface ClickUpSpace {
  id: string;
  name: string;
  statuses: Array<{
    status: string;
    type: string;
    color: string;
  }>;
}

export interface ClickUpTeam {
  id: string;
  name: string;
  color: string;
}

export interface WorkspaceMapping {
  teamId?: string;
  spaceId?: string;
  listId?: string;
  teamName?: string;
  spaceName?: string;
  listName?: string;
}

export interface ClickUpTimeEntry {
  id: string;
  task: {
    id: string;
    name: string;
  };
  start: string; // Timestamp
  end?: string; // Timestamp
  duration: number; // In milliseconds
  user: {
    id: number;
    username: string;
  };
}
