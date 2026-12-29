const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// 当前数据库版本
const DATABASE_VERSION = 16;

class TodoXDatabase {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = null;
    this.currentVersion = DATABASE_VERSION;
  }

  /**
   * 初始化数据库连接
   */
  init() {
    try {
      // 确保数据库目录存在
      const dbDir = path.dirname(this.dbPath);
      if (!fs.existsSync(dbDir)) {
        fs.mkdirSync(dbDir, { recursive: true });
      }

      // 创建或打开数据库
      this.db = new Database(this.dbPath);
      this.db.pragma('journal_mode = WAL'); // 启用 WAL 模式提升性能
      // 检查并执行数据库迁移
      this.checkAndMigrate();

      // 创建基础表结构
      this.createTables();
      
     
      console.log('Database initialized successfully:', this.dbPath);
      return true;
    } catch (error) {
      console.error('Database initialization failed:', error);
      return false;
    }
  }

  /**
   * 创建数据库表结构
   */
  createTables() {
    // 项目分组表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        "order" INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // 密码本分组表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS password_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        "order" INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // 密码本条目表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS password_entries (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        account TEXT NOT NULL,
        password TEXT NOT NULL,
        totp_secret TEXT,
        website TEXT,
        note TEXT,
        "order" INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (group_id) REFERENCES password_groups(id) ON DELETE CASCADE
      )
    `);

    // 项目表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT,
        icon TEXT,
        group_id TEXT,
        priority TEXT DEFAULT 'medium',
        "order" INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // 任务表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS todos (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        text TEXT NOT NULL,
        completed INTEGER DEFAULT 0,
        pinned INTEGER DEFAULT 0,
        status TEXT DEFAULT 'todo',
        priority TEXT DEFAULT 'medium',
        due_date TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        "order" INTEGER DEFAULT 0,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      )
    `);

    // 子任务表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS subtasks (
        id TEXT PRIMARY KEY,
        todo_id TEXT NOT NULL,
        text TEXT NOT NULL,
        completed INTEGER DEFAULT 0,
        weight INTEGER DEFAULT 3,
        requires_input INTEGER DEFAULT 0,
        input_value TEXT,
        "order" INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (todo_id) REFERENCES todos(id) ON DELETE CASCADE
      )
    `);

    // 进度记录表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS progress_records (
        id TEXT PRIMARY KEY,
        todo_id TEXT NOT NULL,
        description TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (todo_id) REFERENCES todos(id) ON DELETE CASCADE
      )
    `);

    // 图片附件表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS images (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);

    // 会话表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // 消息表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        image_path TEXT,
        thinking TEXT,
        "order" INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      )
    `);

    // 设置表（用于存储各种配置）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // SSH 连接器表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ssh_connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER DEFAULT 22,
        username TEXT,
        proxy_type TEXT DEFAULT 'none',
        proxy_host TEXT,
        proxy_port INTEGER,
        proxy_username TEXT,
        private_key_path TEXT,
        password TEXT,
        remote_command TEXT,
        note TEXT,
        connection_type TEXT DEFAULT 'direct',
        bastion_type TEXT DEFAULT 'gateshell',
        bastion_id TEXT,
        asset_name TEXT,
        totp_secret TEXT,
        totp_config TEXT,
        asset_username TEXT,
        asset_password TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_connected_at TEXT
      )
    `);

    // 文档表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT,
        parent_id TEXT,
        type TEXT DEFAULT 'document',
        order_index INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // 数据库版本表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS db_version (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL,
        description TEXT
      )
    `);

    // 人物画像表（情感分析）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS persons (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        avatar TEXT,
        profile TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // 聊天记录表（情感分析）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chat_records (
        id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        content TEXT NOT NULL,
        emotion TEXT,
        timestamp TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (person_id) REFERENCES persons(id) ON DELETE CASCADE
      )
    `);

    // 日记记录表（情感分析）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS diaries (
        id TEXT PRIMARY KEY,
        person_id TEXT,
        title TEXT,
        content TEXT NOT NULL,
        emotion TEXT,
        tags TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // 创建索引
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_password_entries_group ON password_entries(group_id);
      CREATE INDEX IF NOT EXISTS idx_projects_group ON projects(group_id);
      CREATE INDEX IF NOT EXISTS idx_todos_project ON todos(project_id);
      CREATE INDEX IF NOT EXISTS idx_subtasks_todo ON subtasks(todo_id);
      CREATE INDEX IF NOT EXISTS idx_progress_todo ON progress_records(todo_id);
      CREATE INDEX IF NOT EXISTS idx_images_entity ON images(entity_type, entity_id);
      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_chat_records_person ON chat_records(person_id);
      CREATE INDEX IF NOT EXISTS idx_diaries_person ON diaries(person_id);
      CREATE INDEX IF NOT EXISTS idx_ssh_connections_last_connected ON ssh_connections(last_connected_at DESC);
    `);

    // 修复旧库中密码本表结构不完整的问题
    this.ensurePasswordVaultSchema();
    this.ensureSshConnectionsSchema();
  }

  /**
   * 验证并补全 SSH 连接表堡垒机相关字段
   */
  ensureSshConnectionsSchema() {
    const tableInfo = this.db.prepare('PRAGMA table_info(ssh_connections)').all();
    const columnNames = tableInfo.map(col => col.name);
    if (columnNames.length === 0) return;

    const additions = [
      ['connection_type', "ALTER TABLE ssh_connections ADD COLUMN connection_type TEXT DEFAULT 'direct';"],
      ['bastion_type', "ALTER TABLE ssh_connections ADD COLUMN bastion_type TEXT DEFAULT 'gateshell';"],
      ['bastion_id', 'ALTER TABLE ssh_connections ADD COLUMN bastion_id TEXT;'],
      ['asset_name', 'ALTER TABLE ssh_connections ADD COLUMN asset_name TEXT;'],
      ['totp_secret', 'ALTER TABLE ssh_connections ADD COLUMN totp_secret TEXT;'],
      ['totp_config', 'ALTER TABLE ssh_connections ADD COLUMN totp_config TEXT;'],
      ['asset_username', 'ALTER TABLE ssh_connections ADD COLUMN asset_username TEXT;'],
      ['asset_password', 'ALTER TABLE ssh_connections ADD COLUMN asset_password TEXT;']
    ];

    for (const [colName, sql] of additions) {
      if (!columnNames.includes(colName)) {
        this.db.exec(sql);
      }
    }
  }

  /**
   * 验证并修复密码本表结构
   */
  ensurePasswordVaultSchema() {
    const groupTableInfo = this.db.prepare('PRAGMA table_info(password_groups)').all();
    const groupColumns = groupTableInfo.map(col => col.name);

    if (groupColumns.length > 0) {
      if (!groupColumns.includes('order')) {
        this.db.exec('ALTER TABLE password_groups ADD COLUMN "order" INTEGER DEFAULT 0;');
        console.log('✓ 已为 password_groups 表添加 order 字段');
      }
      if (!groupColumns.includes('created_at')) {
        this.db.exec('ALTER TABLE password_groups ADD COLUMN created_at TEXT;');
        this.db.exec("UPDATE password_groups SET created_at = datetime('now') WHERE created_at IS NULL OR created_at = '';");
        console.log('✓ 已为 password_groups 表添加 created_at 字段');
      }
      if (!groupColumns.includes('updated_at')) {
        this.db.exec('ALTER TABLE password_groups ADD COLUMN updated_at TEXT;');
        this.db.exec("UPDATE password_groups SET updated_at = datetime('now') WHERE updated_at IS NULL OR updated_at = '';");
        console.log('✓ 已为 password_groups 表添加 updated_at 字段');
      }
    }

    const entryTableInfo = this.db.prepare('PRAGMA table_info(password_entries)').all();
    const entryColumns = entryTableInfo.map(col => col.name);

    if (entryColumns.length > 0) {
      if (!entryColumns.includes('order')) {
        this.db.exec('ALTER TABLE password_entries ADD COLUMN "order" INTEGER DEFAULT 0;');
        console.log('✓ 已为 password_entries 表添加 order 字段');
      }
      if (!entryColumns.includes('website')) {
        this.db.exec('ALTER TABLE password_entries ADD COLUMN website TEXT;');
        console.log('✓ 已为 password_entries 表添加 website 字段');
      }
      if (!entryColumns.includes('totp_secret')) {
        this.db.exec('ALTER TABLE password_entries ADD COLUMN totp_secret TEXT;');
        console.log('✓ 已为 password_entries 表添加 totp_secret 字段');
      }
      if (!entryColumns.includes('note')) {
        this.db.exec('ALTER TABLE password_entries ADD COLUMN note TEXT;');
        console.log('✓ 已为 password_entries 表添加 note 字段');
      }
      if (!entryColumns.includes('created_at')) {
        this.db.exec('ALTER TABLE password_entries ADD COLUMN created_at TEXT;');
        this.db.exec("UPDATE password_entries SET created_at = datetime('now') WHERE created_at IS NULL OR created_at = '';");
        console.log('✓ 已为 password_entries 表添加 created_at 字段');
      }
      if (!entryColumns.includes('updated_at')) {
        this.db.exec('ALTER TABLE password_entries ADD COLUMN updated_at TEXT;');
        this.db.exec("UPDATE password_entries SET updated_at = datetime('now') WHERE updated_at IS NULL OR updated_at = '';");
        console.log('✓ 已为 password_entries 表添加 updated_at 字段');
      }
    }
  }

  /**
   * 关闭数据库连接
   */
  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  // ==================== 项目相关操作 ====================

  /**
   * 获取所有项目
   */
  getProjects() {
    const stmt = this.db.prepare('SELECT * FROM projects ORDER BY "order" ASC');
    return stmt.all();
  }


  /**
   * 获取所有项目分组
   */
  getProjectGroups() {
    const stmt = this.db.prepare('SELECT * FROM project_groups ORDER BY "order" ASC');
    return stmt.all();
  }

  /**
   * 获取所有密码本分组
   */
  getPasswordGroups() {
    const stmt = this.db.prepare('SELECT * FROM password_groups ORDER BY "order" ASC, updated_at DESC');
    return stmt.all();
  }

  /**
   * 添加密码本分组
   */
  addPasswordGroup(group) {
    const stmt = this.db.prepare(`
      INSERT INTO password_groups (id, name, "order", created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(
      String(group.id),
      group.name,
      group.order || 0,
      group.createdAt || group.created_at || new Date().toISOString(),
      new Date().toISOString()
    );
  }

  /**
   * 更新密码本分组
   */
  updatePasswordGroup(groupId, updates) {
    const fields = [];
    const values = [];

    if (updates.name !== undefined) {
      fields.push('name = ?');
      values.push(updates.name);
    }
    if (updates.order !== undefined) {
      fields.push('"order" = ?');
      values.push(updates.order);
    }

    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(groupId));

    const stmt = this.db.prepare(`
      UPDATE password_groups SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除密码本分组
   */
  deletePasswordGroup(groupId) {
    const transaction = this.db.transaction(() => {
      this.db.prepare('DELETE FROM password_entries WHERE group_id = ?').run(String(groupId));
      this.db.prepare('DELETE FROM password_groups WHERE id = ?').run(String(groupId));
    });

    transaction();
  }

  /**
   * 获取所有密码本条目
   */
  getPasswordEntries() {
    const stmt = this.db.prepare('SELECT * FROM password_entries ORDER BY "order" ASC, updated_at DESC');
    return stmt.all();
  }

  /**
   * 添加密码本条目
   */
  addPasswordEntry(entry) {
    const stmt = this.db.prepare(`
      INSERT INTO password_entries (id, group_id, account, password, totp_secret, website, note, "order", created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      String(entry.id),
      String(entry.groupId ?? entry.group_id),
      entry.account,
      entry.password,
      entry.totpSecret ?? entry.totp_secret ?? null,
      entry.website || '',
      entry.note || '',
      entry.order || 0,
      entry.createdAt || entry.created_at || new Date().toISOString(),
      new Date().toISOString()
    );
  }

  /**
   * 更新密码本条目
   */
  updatePasswordEntry(entryId, updates) {
    const fields = [];
    const values = [];

    if (updates.groupId !== undefined || updates.group_id !== undefined) {
      const groupId = updates.groupId ?? updates.group_id;
      fields.push('group_id = ?');
      values.push(String(groupId));
    }
    if (updates.account !== undefined) {
      fields.push('account = ?');
      values.push(updates.account);
    }
    if (updates.password !== undefined) {
      fields.push('password = ?');
      values.push(updates.password);
    }
    if (updates.totpSecret !== undefined || updates.totp_secret !== undefined) {
      const totpSecret = updates.totpSecret ?? updates.totp_secret ?? null;
      fields.push('totp_secret = ?');
      values.push(totpSecret);
    }
    if (updates.website !== undefined) {
      fields.push('website = ?');
      values.push(updates.website || '');
    }
    if (updates.note !== undefined) {
      fields.push('note = ?');
      values.push(updates.note || '');
    }
    if (updates.order !== undefined) {
      fields.push('"order" = ?');
      values.push(updates.order);
    }

    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(entryId));

    const stmt = this.db.prepare(`
      UPDATE password_entries SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除密码本条目
   */
  deletePasswordEntry(entryId) {
    this.db.prepare('DELETE FROM password_entries WHERE id = ?').run(String(entryId));
  }

  /**
   * 添加单个项目分组
   */
  addProjectGroup(group) {
    const stmt = this.db.prepare(`
      INSERT INTO project_groups (id, name, "order", created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(
      String(group.id),
      group.name,
      group.order || 0,
      group.createdAt || group.created_at || new Date().toISOString(),
      new Date().toISOString()
    );
  }

  /**
   * 更新单个项目分组
   */
  updateProjectGroup(groupId, updates) {
    const fields = [];
    const values = [];

    if (updates.name !== undefined) {
      fields.push('name = ?');
      values.push(updates.name);
    }
    if (updates.order !== undefined) {
      fields.push('"order" = ?');
      values.push(updates.order);
    }

    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(groupId));

    const stmt = this.db.prepare(`
      UPDATE project_groups SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除单个项目分组
   */
  deleteProjectGroup(groupId) {
    const transaction = this.db.transaction(() => {
      this.db.prepare('UPDATE projects SET group_id = NULL WHERE group_id = ?').run(String(groupId));
      this.db.prepare('DELETE FROM project_groups WHERE id = ?').run(String(groupId));
    });

    transaction();
  }

  /**
   * 添加单个项目
   */
  addProject(project) {
    const stmt = this.db.prepare(`
        INSERT INTO projects (id, name, color, icon, group_id, priority, "order", created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
    const groupId = project.groupId ?? project.group_id ?? null;
    stmt.run(
          String(project.id),
          project.name,
          project.color || null,
          project.icon || null,
          groupId ? String(groupId) : null,
          project.priority || 'medium',
          project.order || 0,
      project.createdAt || project.created_at || new Date().toISOString(),
          new Date().toISOString()
        );
  }

  /**
   * 更新单个项目
   */
  updateProject(projectId, updates) {
    const fields = [];
    const values = [];
    
    if (updates.name !== undefined) {
      fields.push('name = ?');
      values.push(updates.name);
    }
    if (updates.color !== undefined) {
      fields.push('color = ?');
      values.push(updates.color);
    }
    if (updates.icon !== undefined) {
      fields.push('icon = ?');
      values.push(updates.icon);
    }
    if (updates.order !== undefined) {
      fields.push('"order" = ?');
      values.push(updates.order);
    }
    if (updates.groupId !== undefined || updates.group_id !== undefined) {
      const groupId = updates.groupId ?? updates.group_id ?? null;
      fields.push('group_id = ?');
      values.push(groupId ? String(groupId) : null);
    }
    if (updates.priority !== undefined) {
      fields.push('priority = ?');
      values.push(updates.priority || 'medium');
    }
    
    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(projectId));
    
    const stmt = this.db.prepare(`
      UPDATE projects SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除单个项目
   */
  deleteProject(projectId) {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(String(projectId));
  }

  /**
   * 保存项目（批量替换，仅用于迁移）
   * @deprecated 迁移后不再使用
   */
  saveProjects(projects) {
    const transaction = this.db.transaction(() => {
      projects.forEach(project => {
        this.addProject(project);
      });
    });
    transaction();
  }

  // ==================== 任务相关操作 ====================

  /**
   * 清理孤立任务（project_id 为空或不存在的任务）
   */
  cleanOrphanedTasks() {
    try {
      // 删除 project_id 为 NULL 的任务
      const result = this.db.prepare('DELETE FROM todos WHERE project_id IS NULL').run();
      return result.changes;
    } catch (error) {
      console.error('Failed to clean orphaned tasks:', error);
      return 0;
    }
  }

  /**
   * 获取所有任务（包含子任务、进度记录、图片）
   */
  getTodos() {
    const todos = this.db.prepare('SELECT * FROM todos ORDER BY "order" ASC').all();
    
    // 为每个任务加载子任务、进度记录和图片
    todos.forEach(todo => {
      // 转换布尔值
      todo.completed = Boolean(todo.completed);
      todo.pinned = Boolean(todo.pinned);
      
      // 加载子任务
      const subtasks = this.db.prepare(`
        SELECT * FROM subtasks WHERE todo_id = ? ORDER BY "order" ASC
      `).all(todo.id);
      todo.subtasks = subtasks.map(st => ({
        id: st.id,
        text: st.text,
        completed: Boolean(st.completed),
        weight: st.weight || 3,
        requiresInput: Boolean(st.requires_input),
        inputValue: st.input_value || '',
        order: st.order,
        createdAt: st.created_at,
        images: this.getImages('subtask', st.id)
      }));
      
      // 加载进度记录（使用前端的字段名 progress 和 text）
      const progressRecords = this.db.prepare(`
        SELECT * FROM progress_records WHERE todo_id = ? ORDER BY created_at DESC
      `).all(todo.id);
      todo.progress = progressRecords.map(pr => ({
        id: pr.id,
        text: pr.description,  // 数据库用 description，前端用 text
        createdAt: pr.created_at,
        images: this.getImages('progress', pr.id)
      }));
      
      // 加载任务图片
      todo.images = this.getImages('todo', todo.id);
      
      // 转换字段名为驼峰命名
      todo.projectId = todo.project_id;
      todo.dueDate = todo.due_date;
      todo.createdAt = todo.created_at;
      todo.startedAt = todo.started_at;
      todo.completedAt = todo.completed_at;
      todo.status = todo.status || (todo.completed ? 'done' : 'todo');
      
      // 删除下划线命名的字段
      delete todo.project_id;
      delete todo.due_date;
      delete todo.created_at;
      delete todo.started_at;
      delete todo.completed_at;
      delete todo.updated_at;
    });
    
    return todos;
  }

  /**
   * 添加单个任务
   */
  addTodo(todo) {
    const stmt = this.db.prepare(`
      INSERT INTO todos (
        id, project_id, text, completed, pinned, status, priority, due_date, 
        created_at, started_at, completed_at, "order", updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      String(todo.id),
      todo.projectId || todo.project_id ? String(todo.projectId || todo.project_id) : null,
      todo.text,
      todo.completed ? 1 : 0,
      todo.pinned ? 1 : 0,
      todo.status || (todo.completed ? 'done' : 'todo'),
      todo.priority || 'medium',
      todo.dueDate || todo.due_date || null,
      todo.createdAt || todo.created_at || new Date().toISOString(),
      todo.startedAt || todo.started_at || null,
      todo.completedAt || todo.completed_at || null,
      todo.order || 0,
      new Date().toISOString()
    );
    
    // 保存任务图片
    if (todo.images && todo.images.length > 0) {
      this.saveImages('todo', String(todo.id), todo.images);
    }
    
    // 保存子任务
    if (todo.subtasks && todo.subtasks.length > 0) {
      todo.subtasks.forEach(subtask => {
        this.addSubtask(String(todo.id), subtask);
      });
    }
    
    // 保存进度记录
    const progressList = todo.progressRecords || todo.progress || [];
    if (progressList.length > 0) {
      progressList.forEach(record => {
        this.addProgressRecord(String(todo.id), record);
      });
    }
  }

  /**
   * 批量添加任务（事务内执行，用于计划/导入等场景加速）
   * @param {Array} todos
   */
  addTodosBatch(todos) {
    if (!Array.isArray(todos) || todos.length === 0) {
      return
    }

    const run = this.db.transaction((items) => {
      items.forEach((todo) => this.addTodo(todo))
    })

    run(todos)
  }

  /**
   * 更新单个任务
   */
  updateTodo(todoId, updates) {
    const fields = [];
    const values = [];
    
    if (updates.text !== undefined) {
      fields.push('text = ?');
      values.push(updates.text);
    }
    if (updates.completed !== undefined) {
      fields.push('completed = ?');
      values.push(updates.completed ? 1 : 0);
    }
    if (updates.pinned !== undefined) {
      fields.push('pinned = ?');
      values.push(updates.pinned ? 1 : 0);
    }
    if (updates.priority !== undefined) {
      fields.push('priority = ?');
      values.push(updates.priority);
    }
    if (updates.status !== undefined) {
      fields.push('status = ?');
      values.push(updates.status);
    }
    if (updates.dueDate !== undefined) {
      fields.push('due_date = ?');
      values.push(updates.dueDate);
    }
    if (updates.completedAt !== undefined) {
      fields.push('completed_at = ?');
      values.push(updates.completedAt);
    }
    if (updates.startedAt !== undefined) {
      fields.push('started_at = ?');
      values.push(updates.startedAt);
    }
    if (updates.order !== undefined) {
      fields.push('"order" = ?');
      values.push(updates.order);
    }
    if (updates.projectId !== undefined) {
      fields.push('project_id = ?');
      values.push(updates.projectId ? String(updates.projectId) : null);
    }
    
    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(todoId));
    
    const stmt = this.db.prepare(`
      UPDATE todos SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
    
    // 如果更新了图片，重新保存
    if (updates.images !== undefined) {
      this.saveImages('todo', String(todoId), updates.images);
    }
  }

  /**
   * 删除单个任务（及其子任务、进度记录）
   */
  deleteTodo(todoId) {
    // 外键级联删除会自动删除子任务和进度记录
    this.db.prepare('DELETE FROM todos WHERE id = ?').run(String(todoId));
  }

  /**
   * 添加子任务
   */
  addSubtask(todoId, subtask) {
    const stmt = this.db.prepare(`
      INSERT INTO subtasks (id, todo_id, text, completed, weight, requires_input, input_value, "order", created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      String(subtask.id),
      String(todoId),
      subtask.text,
      subtask.completed ? 1 : 0,
      subtask.weight || 3,
      subtask.requiresInput || subtask.requires_input ? 1 : 0,
      subtask.inputValue || subtask.input_value || null,
      subtask.order || 0,
      subtask.createdAt || subtask.created_at || new Date().toISOString(),
      new Date().toISOString()
    );
    
    // 保存子任务图片
    if (subtask.images && subtask.images.length > 0) {
      this.saveImages('subtask', String(subtask.id), subtask.images);
    }
  }

  /**
   * 更新子任务
   */
  updateSubtask(subtaskId, updates) {
    const fields = [];
    const values = [];
    
    if (updates.text !== undefined) {
      fields.push('text = ?');
      values.push(updates.text);
    }
    if (updates.completed !== undefined) {
      fields.push('completed = ?');
      values.push(updates.completed ? 1 : 0);
    }
    if (updates.weight !== undefined) {
      fields.push('weight = ?');
      values.push(updates.weight);
    }
    if (updates.requiresInput !== undefined) {
      fields.push('requires_input = ?');
      values.push(updates.requiresInput ? 1 : 0);
    }
    if (updates.inputValue !== undefined) {
      fields.push('input_value = ?');
      values.push(updates.inputValue);
    }
    if (updates.order !== undefined) {
      fields.push('"order" = ?');
      values.push(updates.order);
    }
    
    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(subtaskId));
    
    const stmt = this.db.prepare(`
      UPDATE subtasks SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
    
    // 如果更新了图片，重新保存
    if (updates.images !== undefined) {
      this.saveImages('subtask', String(subtaskId), updates.images);
    }
  }

  /**
   * 删除子任务
   */
  deleteSubtask(subtaskId) {
    this.db.prepare('DELETE FROM subtasks WHERE id = ?').run(String(subtaskId));
  }

  /**
   * 批量替换任务的所有子任务（用于AI修改子任务列表）
   * 使用事务确保原子性
   */
  replaceSubtasks(todoId, subtasks) {
    const transaction = this.db.transaction(() => {
      // 1. 删除该任务的所有现有子任务
      this.db.prepare('DELETE FROM subtasks WHERE todo_id = ?').run(String(todoId));
      
      // 2. 插入新的子任务列表
      if (subtasks && subtasks.length > 0) {
        const stmt = this.db.prepare(`
          INSERT INTO subtasks (id, todo_id, text, completed, weight, requires_input, input_value, "order", created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        
        subtasks.forEach((subtask, index) => {
          stmt.run(
            String(subtask.id),
            String(todoId),
            subtask.text,
            subtask.completed ? 1 : 0,
            subtask.weight || 3,
            subtask.requiresInput || subtask.requires_input ? 1 : 0,
            subtask.inputValue || subtask.input_value || null,
            subtask.order !== undefined ? subtask.order : index,
            subtask.createdAt || subtask.created_at || new Date().toISOString(),
            new Date().toISOString()
          );
          
          // 保存子任务图片
          if (subtask.images && subtask.images.length > 0) {
            this.saveImages('subtask', String(subtask.id), subtask.images);
          }
        });
      }
    });
    
    transaction();
  }

  /**
   * 添加进度记录
   */
  addProgressRecord(todoId, record) {
    const stmt = this.db.prepare(`
      INSERT INTO progress_records (id, todo_id, description, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      String(record.id),
      String(todoId),
      record.description || record.text || '',
      record.createdAt || record.created_at || new Date().toISOString(),
      new Date().toISOString()
    );
    
    // 保存进度记录图片
    if (record.images && record.images.length > 0) {
      this.saveImages('progress', String(record.id), record.images);
    }
  }

  /**
   * 更新进度记录
   */
  updateProgressRecord(recordId, updates) {
    const fields = [];
    const values = [];
    
    if (updates.text !== undefined || updates.description !== undefined) {
      fields.push('description = ?');
      values.push(updates.text || updates.description);
    }
    
    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(recordId));
    
    const stmt = this.db.prepare(`
      UPDATE progress_records SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
    
    // 如果更新了图片，重新保存
    if (updates.images !== undefined) {
      this.saveImages('progress', String(recordId), updates.images);
    }
  }

  /**
   * 删除进度记录
   */
  deleteProgressRecord(recordId) {
    this.db.prepare('DELETE FROM progress_records WHERE id = ?').run(String(recordId));
  }

  // ==================== 图片相关操作 ====================

  /**
   * 获取实体的图片列表
   */
  getImages(entityType, entityId) {
    const stmt = this.db.prepare(`
      SELECT file_name FROM images 
      WHERE entity_type = ? AND entity_id = ?
      ORDER BY created_at ASC
    `);
    const images = stmt.all(entityType, String(entityId));
    return images.map(img => img.file_name);
  }

  /**
   * 保存实体的图片列表
   */
  saveImages(entityType, entityId, fileNames) {
    // 先删除旧的图片记录
    this.db.prepare('DELETE FROM images WHERE entity_type = ? AND entity_id = ?')
      .run(entityType, String(entityId));
    
    // 插入新的图片记录
    if (fileNames && fileNames.length > 0) {
      const insert = this.db.prepare(`
        INSERT INTO images (id, entity_type, entity_id, file_name, created_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      
      fileNames.forEach(fileName => {
        const id = `img_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        insert.run(id, entityType, String(entityId), fileName, new Date().toISOString());
      });
    }
  }

  // ==================== 会话相关操作 ====================

  /**
   * 获取所有会话（包含消息）
   */
  getConversations() {
    const conversations = this.db.prepare(`
      SELECT * FROM conversations ORDER BY updated_at DESC
    `).all();
    
    conversations.forEach(conv => {
      // 加载会话消息
      const messages = this.db.prepare(`
        SELECT * FROM messages WHERE conversation_id = ? ORDER BY "order" ASC
      `).all(conv.id);
      
      conv.messages = messages.map(msg => {
        // 解析 content（可能是字符串或 JSON 序列化的数组）
        let content = msg.content;
        if (typeof content === 'string' && (content.startsWith('[') || content.startsWith('{'))) {
          try {
            content = JSON.parse(content);
          } catch (error) {
            // 解析失败，保持原字符串
          }
        }
        
        const message = {
          id: msg.id,
          role: msg.role,
          content: content,
          imagePath: msg.image_path,
          thinking: msg.thinking,
          createdAt: msg.created_at
        };
        
        // 解析额外数据
        if (msg.extra_data) {
          try {
            const extraData = JSON.parse(msg.extra_data);
            Object.assign(message, extraData);
          } catch (error) {
            console.error('解析消息额外数据失败:', error);
          }
        }
        
        return message;
      });
      
      conv.createdAt = conv.created_at;
      conv.updatedAt = conv.updated_at;
      delete conv.created_at;
      delete conv.updated_at;
      
      // 读取 roleId 和 projectIds
      conv.roleId = conv.role_id || null;
      if (conv.project_ids) {
        try {
          conv.projectIds = JSON.parse(conv.project_ids);
        } catch (error) {
          conv.projectIds = [];
        }
      } else {
        conv.projectIds = [];
      }
      delete conv.role_id;
      delete conv.project_ids;
    });
    
    return conversations;
  }

  /**
   * 添加单个会话
   */
  addConversation(conversation) {
    const stmt = this.db.prepare(`
      INSERT INTO conversations (id, title, created_at, updated_at, role_id, project_ids)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      String(conversation.id),
      conversation.title,
      conversation.createdAt || conversation.created_at || new Date().toISOString(),
      conversation.updatedAt || conversation.updated_at || new Date().toISOString(),
      conversation.roleId || null,
      conversation.projectIds && conversation.projectIds.length > 0 ? JSON.stringify(conversation.projectIds) : null
    );
    
    // 保存消息
    if (conversation.messages && conversation.messages.length > 0) {
      conversation.messages.forEach((msg, index) => {
        this.addMessage(String(conversation.id), msg, index);
      });
    }
  }

  /**
   * 更新单个会话
   */
  updateConversation(conversationId, updates) {
    const fields = [];
    const values = [];
    
    if (updates.title !== undefined) {
      fields.push('title = ?');
      values.push(updates.title);
    }
    if (updates.roleId !== undefined) {
      fields.push('role_id = ?');
      values.push(updates.roleId);
    }
    if (updates.projectIds !== undefined) {
      fields.push('project_ids = ?');
      values.push(updates.projectIds && updates.projectIds.length > 0 ? JSON.stringify(updates.projectIds) : null);
    }
    
    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(conversationId));
    
    const stmt = this.db.prepare(`
      UPDATE conversations SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除单个会话（及其所有消息）
   */
  deleteConversation(conversationId) {
    // 外键级联删除会自动删除消息
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(String(conversationId));
  }

  /**
   * 添加消息
   */
  addMessage(conversationId, message, order) {
    // 确保消息有ID，如果没有则生成一个
    const messageId = message.id || `${Date.now()}${Math.random().toString(36).substring(2, 5)}`
    
    // 准备额外数据（tool_calls, reasoning_content, images等）
    const extraData = {};
    if (message.tool_calls) extraData.tool_calls = message.tool_calls;
    if (message.tool_call_id) extraData.tool_call_id = message.tool_call_id;
    if (message.name) extraData.name = message.name;
    if (message.reasoning_content) extraData.reasoning_content = message.reasoning_content;
    if (message.images) extraData.images = message.images;
    if (message.timestamp) extraData.timestamp = message.timestamp;
    if (message.isProgress) extraData.isProgress = message.isProgress;
    
    const stmt = this.db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, image_path, thinking, "order", created_at, extra_data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      String(messageId),
      String(conversationId),
      message.role,
      typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
      message.imagePath || message.image_path || null,
      message.thinking || null,
      order !== undefined ? order : 0,
      message.createdAt || message.created_at || new Date().toISOString(),
      Object.keys(extraData).length > 0 ? JSON.stringify(extraData) : null
    );
  }

  /**
   * 更新消息
   */
  updateMessage(messageId, updates) {
    const fields = [];
    const values = [];
    
    if (updates.content !== undefined) {
      fields.push('content = ?');
      values.push(updates.content);
    }
    if (updates.thinking !== undefined) {
      fields.push('thinking = ?');
      values.push(updates.thinking);
    }
    
    values.push(messageId);
    
    if (fields.length > 0) {
      const stmt = this.db.prepare(`
        UPDATE messages SET ${fields.join(', ')} WHERE id = ?
      `);
      stmt.run(...values);
    }
  }

  /**
   * 删除消息
   */
  deleteMessage(messageId) {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(messageId);
  }

  /**
   * 保存会话数据（增量保存，用于保存当前会话的消息）
   * 只删除和更新传入的会话，不影响其他会话
   */
  saveConversations(conversationsData) {
    const transaction = this.db.transaction(() => {
      conversationsData.conversations.forEach(conv => {
        // 检查会话是否已存在
        const existingConv = this.db.prepare('SELECT id FROM conversations WHERE id = ?').get(conv.id);
        
        if (existingConv) {
          // 会话已存在，更新会话信息
          this.db.prepare(`
            UPDATE conversations 
            SET title = ?, updated_at = ?, role_id = ?, project_ids = ?
            WHERE id = ?
          `).run(
            conv.title,
            conv.updatedAt || conv.updated_at || new Date().toISOString(),
            conv.roleId || null,
            conv.projectIds && conv.projectIds.length > 0 ? JSON.stringify(conv.projectIds) : null,
            conv.id
          );
          
          // 删除该会话的所有旧消息
          this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(conv.id);
        } else {
          // 会话不存在，插入新会话
          this.db.prepare(`
            INSERT INTO conversations (id, title, created_at, updated_at, role_id, project_ids)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(
            conv.id,
            conv.title,
            conv.createdAt || conv.created_at || new Date().toISOString(),
            conv.updatedAt || conv.updated_at || new Date().toISOString(),
            conv.roleId || null,
            conv.projectIds && conv.projectIds.length > 0 ? JSON.stringify(conv.projectIds) : null
          );
        }
        
        // 插入新消息（使用 addMessage 方法）
        if (conv.messages && conv.messages.length > 0) {
          conv.messages.forEach((msg, index) => {
            this.addMessage(conv.id, msg, index);
          });
        }
      });
    });
    
    transaction();
  }

  // ==================== 设置相关操作 ====================

  /**
   * 获取设置值
   */
  getSetting(key) {
    const stmt = this.db.prepare('SELECT value FROM settings WHERE key = ?');
    const result = stmt.get(key);
    return result ? result.value : null;
  }

  /**
   * 设置配置值
   */
  setSetting(key, value) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO settings (key, value, updated_at)
      VALUES (?, ?, ?)
    `);
    stmt.run(key, value, new Date().toISOString());
  }

  /**
   * 删除设置
   */
  deleteSetting(key) {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  // ==================== SSH 连接器相关操作 ====================

  /**
   * 获取所有 SSH 连接
   */
  getSshConnections() {
    const stmt = this.db.prepare(`
      SELECT * FROM ssh_connections
      ORDER BY
        CASE WHEN last_connected_at IS NULL OR last_connected_at = '' THEN 1 ELSE 0 END ASC,
        last_connected_at DESC,
        updated_at DESC,
        name COLLATE NOCASE ASC
    `);

    return stmt.all().map(connection => ({
      id: connection.id,
      name: connection.name,
      host: connection.host,
      port: connection.port || 22,
      username: connection.username || '',
      proxyType: connection.proxy_type || 'none',
      proxyHost: connection.proxy_host || '',
      proxyPort: connection.proxy_port || 1080,
      proxyUsername: connection.proxy_username || '',
      privateKeyPath: connection.private_key_path || '',
      password: connection.password || '',
      remoteCommand: connection.remote_command || '',
      note: connection.note || '',
      connectionType: connection.connection_type || 'direct',
      bastionType: connection.bastion_type || 'gateshell',
      bastionId: connection.bastion_id || '',
      assetName: connection.asset_name || '',
      totpSecret: connection.totp_secret || '',
      totpConfig: connection.totp_config || '',
      assetUsername: connection.asset_username || '',
      assetPassword: connection.asset_password || '',
      createdAt: connection.created_at,
      updatedAt: connection.updated_at,
      lastConnectedAt: connection.last_connected_at || ''
    }));
  }

  /**
   * 获取单个 SSH 连接
   */
  getSshConnection(connectionId) {
    const stmt = this.db.prepare('SELECT * FROM ssh_connections WHERE id = ?');
    const connection = stmt.get(String(connectionId));
    if (!connection) return null;

    return {
      id: connection.id,
      name: connection.name,
      host: connection.host,
      port: connection.port || 22,
      username: connection.username || '',
      proxyType: connection.proxy_type || 'none',
      proxyHost: connection.proxy_host || '',
      proxyPort: connection.proxy_port || 1080,
      proxyUsername: connection.proxy_username || '',
      privateKeyPath: connection.private_key_path || '',
      password: connection.password || '',
      remoteCommand: connection.remote_command || '',
      note: connection.note || '',
      connectionType: connection.connection_type || 'direct',
      bastionType: connection.bastion_type || 'gateshell',
      bastionId: connection.bastion_id || '',
      assetName: connection.asset_name || '',
      totpSecret: connection.totp_secret || '',
      totpConfig: connection.totp_config || '',
      assetUsername: connection.asset_username || '',
      assetPassword: connection.asset_password || '',
      createdAt: connection.created_at,
      updatedAt: connection.updated_at,
      lastConnectedAt: connection.last_connected_at || ''
    };
  }

  /**
   * 添加 SSH 连接
   */
  addSshConnection(connection) {
    const createdAt = connection.createdAt || connection.created_at || new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO ssh_connections (
        id, name, host, port, username, proxy_type, proxy_host, proxy_port, proxy_username, private_key_path, password,
        remote_command, note, connection_type, bastion_type, bastion_id, asset_name, totp_secret, totp_config, asset_username, asset_password,
        created_at, updated_at, last_connected_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const totpConfigRaw = connection.totpConfig !== undefined ? connection.totpConfig : connection.totp_config;
    const serializedTotpConfig = totpConfigRaw && typeof totpConfigRaw === 'object'
      ? JSON.stringify(totpConfigRaw)
      : (totpConfigRaw ? String(totpConfigRaw) : null);

    stmt.run(
      String(connection.id),
      connection.name,
      connection.host,
      Number(connection.port) || 22,
      connection.username || null,
      connection.proxyType || connection.proxy_type || 'none',
      connection.proxyHost || connection.proxy_host || null,
      connection.proxyPort ? Number(connection.proxyPort) : (connection.proxy_port ? Number(connection.proxy_port) : null),
      connection.proxyUsername || connection.proxy_username || null,
      connection.privateKeyPath || connection.private_key_path || null,
      connection.password || null,
      connection.remoteCommand || connection.remote_command || null,
      connection.note || null,
      connection.connectionType || connection.connection_type || 'direct',
      connection.bastionType || connection.bastion_type || 'gateshell',
      connection.bastionId || connection.bastion_id || null,
      connection.assetName || connection.asset_name || null,
      connection.totpSecret || connection.totp_secret || null,
      serializedTotpConfig,
      connection.assetUsername || connection.asset_username || null,
      connection.assetPassword || connection.asset_password || null,
      createdAt,
      new Date().toISOString(),
      connection.lastConnectedAt || connection.last_connected_at || null
    );
  }

  /**
   * 更新 SSH 连接
   */
  updateSshConnection(connectionId, updates) {
    const fields = [];
    const values = [];

    if (updates.name !== undefined) {
      fields.push('name = ?');
      values.push(updates.name);
    }
    if (updates.host !== undefined) {
      fields.push('host = ?');
      values.push(updates.host);
    }
    if (updates.port !== undefined) {
      fields.push('port = ?');
      values.push(Number(updates.port) || 22);
    }
    if (updates.username !== undefined) {
      fields.push('username = ?');
      values.push(updates.username || null);
    }
    if (updates.proxyType !== undefined || updates.proxy_type !== undefined) {
      fields.push('proxy_type = ?');
      values.push(updates.proxyType || updates.proxy_type || 'none');
    }
    if (updates.proxyHost !== undefined || updates.proxy_host !== undefined) {
      fields.push('proxy_host = ?');
      values.push(updates.proxyHost || updates.proxy_host || null);
    }
    if (updates.proxyPort !== undefined || updates.proxy_port !== undefined) {
      fields.push('proxy_port = ?');
      values.push(
        updates.proxyPort !== undefined
          ? (updates.proxyPort ? Number(updates.proxyPort) : null)
          : (updates.proxy_port ? Number(updates.proxy_port) : null)
      );
    }
    if (updates.proxyUsername !== undefined || updates.proxy_username !== undefined) {
      fields.push('proxy_username = ?');
      values.push(updates.proxyUsername || updates.proxy_username || null);
    }
    if (updates.privateKeyPath !== undefined || updates.private_key_path !== undefined) {
      fields.push('private_key_path = ?');
      values.push(updates.privateKeyPath || updates.private_key_path || null);
    }
    if (updates.password !== undefined) {
      fields.push('password = ?');
      values.push(updates.password || null);
    }
    if (updates.remoteCommand !== undefined || updates.remote_command !== undefined) {
      fields.push('remote_command = ?');
      values.push(updates.remoteCommand || updates.remote_command || null);
    }
    if (updates.note !== undefined) {
      fields.push('note = ?');
      values.push(updates.note || null);
    }
    if (updates.connectionType !== undefined || updates.connection_type !== undefined) {
      fields.push('connection_type = ?');
      values.push(updates.connectionType || updates.connection_type || 'direct');
    }
    if (updates.bastionType !== undefined || updates.bastion_type !== undefined) {
      fields.push('bastion_type = ?');
      values.push(updates.bastionType || updates.bastion_type || 'gateshell');
    }
    if (updates.bastionId !== undefined || updates.bastion_id !== undefined) {
      fields.push('bastion_id = ?');
      values.push(updates.bastionId || updates.bastion_id || null);
    }
    if (updates.assetName !== undefined || updates.asset_name !== undefined) {
      fields.push('asset_name = ?');
      values.push(updates.assetName || updates.asset_name || null);
    }
    if (updates.totpSecret !== undefined || updates.totp_secret !== undefined) {
      fields.push('totp_secret = ?');
      values.push(updates.totpSecret || updates.totp_secret || null);
    }
    if (updates.totpConfig !== undefined || updates.totp_config !== undefined) {
      const rawCfg = updates.totpConfig !== undefined ? updates.totpConfig : updates.totp_config;
      fields.push('totp_config = ?');
      values.push(rawCfg && typeof rawCfg === 'object' ? JSON.stringify(rawCfg) : (rawCfg ? String(rawCfg) : null));
    }
    if (updates.assetUsername !== undefined || updates.asset_username !== undefined) {
      fields.push('asset_username = ?');
      values.push(updates.assetUsername || updates.asset_username || null);
    }
    if (updates.assetPassword !== undefined || updates.asset_password !== undefined) {
      fields.push('asset_password = ?');
      values.push(updates.assetPassword || updates.asset_password || null);
    }
    if (updates.lastConnectedAt !== undefined || updates.last_connected_at !== undefined) {
      fields.push('last_connected_at = ?');
      values.push(updates.lastConnectedAt || updates.last_connected_at || null);
    }

    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(connectionId));

    const stmt = this.db.prepare(`
      UPDATE ssh_connections SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除 SSH 连接
   */
  deleteSshConnection(connectionId) {
    this.db.prepare('DELETE FROM ssh_connections WHERE id = ?').run(String(connectionId));
  }

  /**
   * 更新最近连接时间
   */
  touchSshConnection(connectionId, connectedAt = new Date().toISOString()) {
    this.db.prepare(`
      UPDATE ssh_connections
      SET last_connected_at = ?, updated_at = ?
      WHERE id = ?
    `).run(connectedAt, connectedAt, String(connectionId));

    return this.getSshConnection(connectionId);
  }

  /**
   * 获取当前项目 ID
   */
  getCurrentProjectId() {
    return this.getSetting('current_project_id');
  }

  /**
   * 设置当前项目 ID
   */
  setCurrentProjectId(projectId) {
    this.setSetting('current_project_id', projectId ? String(projectId) : null);
  }

  /**
   * 获取当前会话 ID
   */
  getCurrentConversationId() {
    return this.getSetting('current_conversation_id');
  }

  /**
   * 设置当前会话 ID
   */
  setCurrentConversationId(conversationId) {
    this.setSetting('current_conversation_id', conversationId ? String(conversationId) : null);
  }

  /**
   * 获取当前文档 ID
   */
  getCurrentDocumentId() {
    return this.getSetting('current_document_id');
  }

  /**
   * 设置当前文档 ID
   */
  setCurrentDocumentId(documentId) {
    this.setSetting('current_document_id', documentId ? String(documentId) : null);
  }

  // ==================== 文档相关操作 ====================

  /**
   * 获取所有文档（包括文件夹）
   */
  getDocuments() {
    const stmt = this.db.prepare('SELECT * FROM documents ORDER BY order_index ASC, updated_at DESC');
    const docs = stmt.all();
    return docs.map(doc => ({
      id: doc.id,
      title: doc.title,
      content: doc.content,
      parentId: doc.parent_id,
      type: doc.type || 'document',
      orderIndex: doc.order_index || 0,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at
    }));
  }

  /**
   * 添加单个文档或文件夹
   */
  addDocument(document) {
    // 获取同级目录下最大的 order_index
    const maxOrderStmt = this.db.prepare(
      'SELECT MAX(order_index) as maxOrder FROM documents WHERE parent_id IS ?'
    );
    const maxOrderResult = maxOrderStmt.get(document.parentId || null);
    const nextOrder = (maxOrderResult?.maxOrder ?? -1) + 1;

    const stmt = this.db.prepare(`
      INSERT INTO documents (id, title, content, parent_id, type, order_index, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      String(document.id),
      document.title || (document.type === 'folder' ? '新建文件夹' : '无标题文档'),
      document.content || '',
      document.parentId || null,
      document.type || 'document',
      document.orderIndex ?? nextOrder,
      document.createdAt || document.created_at || new Date().toISOString(),
      document.updatedAt || document.updated_at || new Date().toISOString()
    );
  }

  /**
   * 更新单个文档
   */
  updateDocument(documentId, updates) {
    const fields = [];
    const values = [];

    if (updates.title !== undefined) {
      fields.push('title = ?');
      values.push(updates.title);
    }
    if (updates.content !== undefined) {
      fields.push('content = ?');
      values.push(updates.content);
    }
    if (updates.parentId !== undefined) {
      fields.push('parent_id = ?');
      values.push(updates.parentId);
    }
    if (updates.type !== undefined) {
      fields.push('type = ?');
      values.push(updates.type);
    }
    if (updates.orderIndex !== undefined) {
      fields.push('order_index = ?');
      values.push(updates.orderIndex);
    }

    fields.push('updated_at = ?');
    values.push(updates.updatedAt || new Date().toISOString());
    values.push(String(documentId));

    const stmt = this.db.prepare(`
      UPDATE documents SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除单个文档（如果是文件夹，递归删除子项）
   */
  deleteDocument(documentId) {
    // 递归删除子项
    const deleteChildren = (parentId) => {
      const children = this.db.prepare('SELECT id, type FROM documents WHERE parent_id = ?').all(parentId);
      for (const child of children) {
        if (child.type === 'folder') {
          deleteChildren(child.id);
        }
        this.db.prepare('DELETE FROM documents WHERE id = ?').run(child.id);
      }
    };

    // 先删除子项
    deleteChildren(String(documentId));
    // 再删除本身
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(String(documentId));
  }

  /**
   * 移动文档或文件夹到新位置
   * @param {string} documentId - 要移动的文档ID
   * @param {string|null} newParentId - 新的父目录ID（null表示移动到根级）
   * @param {number} newOrderIndex - 新的排序索引
   */
  moveDocument(documentId, newParentId, newOrderIndex) {
    const transaction = this.db.transaction(() => {
      // 获取当前文档信息
      const doc = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(String(documentId));
      if (!doc) return;

      const oldParentId = doc.parent_id;
      const oldOrderIndex = doc.order_index;

      // 如果父目录没变，只是调整顺序
      if (oldParentId === newParentId) {
        if (newOrderIndex > oldOrderIndex) {
          // 向下移动：将中间的项向上移
          this.db.prepare(`
            UPDATE documents
            SET order_index = order_index - 1
            WHERE parent_id IS ? AND order_index > ? AND order_index <= ?
          `).run(newParentId, oldOrderIndex, newOrderIndex);
        } else if (newOrderIndex < oldOrderIndex) {
          // 向上移动：将中间的项向下移
          this.db.prepare(`
            UPDATE documents
            SET order_index = order_index + 1
            WHERE parent_id IS ? AND order_index >= ? AND order_index < ?
          `).run(newParentId, newOrderIndex, oldOrderIndex);
        }
      } else {
        // 父目录改变
        // 1. 原父目录中后续项的 order_index 减 1
        this.db.prepare(`
          UPDATE documents
          SET order_index = order_index - 1
          WHERE parent_id IS ? AND order_index > ?
        `).run(oldParentId, oldOrderIndex);

        // 2. 新父目录中目标位置及之后的项 order_index 加 1
        this.db.prepare(`
          UPDATE documents
          SET order_index = order_index + 1
          WHERE parent_id IS ? AND order_index >= ?
        `).run(newParentId, newOrderIndex);
      }

      // 更新当前文档的位置
      this.db.prepare(`
        UPDATE documents
        SET parent_id = ?, order_index = ?, updated_at = ?
        WHERE id = ?
      `).run(newParentId, newOrderIndex, new Date().toISOString(), String(documentId));
    });

    transaction();
  }

  /**
   * 获取文件夹的所有子孙文档ID（用于检测循环引用）
   */
  getDescendantIds(folderId) {
    const ids = [];
    const collectDescendants = (parentId) => {
      const children = this.db.prepare('SELECT id, type FROM documents WHERE parent_id = ?').all(parentId);
      for (const child of children) {
        ids.push(child.id);
        if (child.type === 'folder') {
          collectDescendants(child.id);
        }
      }
    };
    collectDescendants(String(folderId));
    return ids;
  }

  // ==================== 数据迁移相关 ====================

  /**
   * 从 JSON 文件迁移数据（一条一条迁移）
   */
  migrateFromJSON(jsonData) {
    try {
      let migratedCount = {
        projects: 0,
        todos: 0,
        subtasks: 0,
        progressRecords: 0,
        conversations: 0,
        messages: 0
      };

      const transaction = this.db.transaction(() => {
        // 迁移项目（一条一条）
        if (jsonData.projects && jsonData.projects.length > 0) {
          console.log(`开始迁移 ${jsonData.projects.length} 个项目...`);
          jsonData.projects.forEach((project, index) => {
            try {
              this.addProject(project);
              migratedCount.projects++;
              if ((index + 1) % 10 === 0) {
                console.log(`已迁移 ${index + 1}/${jsonData.projects.length} 个项目`);
              }
            } catch (error) {
              console.error(`迁移项目失败 (ID: ${project.id}):`, error);
            }
          });
          
          if (jsonData.currentProjectId) {
            this.setCurrentProjectId(jsonData.currentProjectId);
          }
        }
        
        // 迁移任务（一条一条）
        if (jsonData.todos && jsonData.todos.length > 0) {
          console.log(`开始迁移 ${jsonData.todos.length} 个任务...`);
          jsonData.todos.forEach((todo, index) => {
            try {
              // 统计子任务和进度记录数量
              const subtasksCount = todo.subtasks ? todo.subtasks.length : 0;
              const progressCount = (todo.progressRecords || todo.progress || []).length;
              
              this.addTodo(todo);
              migratedCount.todos++;
              migratedCount.subtasks += subtasksCount;
              migratedCount.progressRecords += progressCount;
              
              if ((index + 1) % 50 === 0) {
                console.log(`已迁移 ${index + 1}/${jsonData.todos.length} 个任务`);
              }
            } catch (error) {
              console.error(`迁移任务失败 (ID: ${todo.id}):`, error);
            }
          });
        }
        
        // 迁移会话（一条一条）
        if (jsonData.conversations && jsonData.conversations.conversations) {
          const convList = jsonData.conversations.conversations;
          console.log(`开始迁移 ${convList.length} 个会话...`);
          
          convList.forEach((conv, index) => {
            try {
              const messagesCount = conv.messages ? conv.messages.length : 0;
              
              this.addConversation(conv);
              migratedCount.conversations++;
              migratedCount.messages += messagesCount;
              
              if ((index + 1) % 10 === 0) {
                console.log(`已迁移 ${index + 1}/${convList.length} 个会话`);
              }
            } catch (error) {
              console.error(`迁移会话失败 (ID: ${conv.id}):`, error);
            }
          });
          
          if (jsonData.conversations.currentConversationId) {
            this.setCurrentConversationId(jsonData.conversations.currentConversationId);
          }
        }
      });
      
      transaction();
      
      console.log('数据迁移完成统计:', migratedCount);
      return { success: true, migratedCount };
    } catch (error) {
      console.error('数据迁移失败:', error);
      return { success: false, error: error.message };
    }
  }

  // ==================== 数据库版本管理 ====================

  /**
   * 获取当前数据库版本
   */
  getDatabaseVersion() {
    try {
      const stmt = this.db.prepare('SELECT MAX(version) as version FROM db_version');
      const result = stmt.get();
      return result && result.version ? result.version : 0;
    } catch (error) {
      console.error('获取数据库版本失败:', error);
      return 0;
    }
  }

  /**
   * 设置数据库版本
   */
  setDatabaseVersion(version, description = '') {
    try {
      const stmt = this.db.prepare(`
        INSERT OR REPLACE INTO db_version (version, applied_at, description)
        VALUES (?, ?, ?)
      `);
      stmt.run(version, new Date().toISOString(), description);
      console.log(`DataBase Version Updated to v${version}: ${description}`);
    } catch (error) {
      console.error('设置数据库版本失败:', error);
    }
  }

  /**
   * 验证并修复文档表的 schema（处理迁移失败的情况）
   */
  verifyAndRepairDocumentsTable() {
    try {
      const tableInfo = this.db.prepare('PRAGMA table_info(documents)').all();
      const columnNames = tableInfo.map(col => col.name);
      let repaired = false;

      if (!columnNames.includes('parent_id')) {
        this.db.exec('ALTER TABLE documents ADD COLUMN parent_id TEXT;');
        console.log('✓ Repaired: Added missing parent_id column to documents table');
        repaired = true;
      }

      if (!columnNames.includes('type')) {
        this.db.exec("ALTER TABLE documents ADD COLUMN type TEXT DEFAULT 'document';");
        console.log('✓ Repaired: Added missing type column to documents table');
        repaired = true;
      }

      if (!columnNames.includes('order_index')) {
        this.db.exec('ALTER TABLE documents ADD COLUMN order_index INTEGER DEFAULT 0;');
        console.log('✓ Repaired: Added missing order_index column to documents table');
        repaired = true;
      }

      if (repaired) {
        console.log('Documents table schema repair completed');
      }
    } catch (error) {
      console.error('Failed to verify/repair documents table:', error);
    }
  }

  /**
   * 检查并执行数据库迁移
   */
  checkAndMigrate() {
    const currentDbVersion = this.getDatabaseVersion();

    // 始终验证并修复文档表 schema（处理迁移失败的情况）
    this.verifyAndRepairDocumentsTable();

    // 如果数据库版本已是最新且有版本记录，无需迁移
    if (currentDbVersion >= this.currentVersion && currentDbVersion > 0) {
      console.log(`Database version v${currentDbVersion} is already the latest`);
      return;
    }

    if (currentDbVersion === 0) {
      console.log('Database version not set, running migrations to align schema');
    }

    // 执行逐版本迁移
    console.log(`Starting database migration: v${currentDbVersion} → v${this.currentVersion}`);

    for (let version = currentDbVersion + 1; version <= this.currentVersion; version++) {
      console.log(`Migrating to version v${version}...`);
      const migrationFunc = this.getMigrationFunction(version);

      if (migrationFunc) {
        try {
          // 在事务中执行迁移
          const transaction = this.db.transaction(() => {
            migrationFunc.call(this);
            this.setDatabaseVersion(version, `迁移至版本 ${version}`);
          });

          transaction();
          console.log(`✓ Successfully migrated to version v${version}`);
        } catch (error) {
          console.error(`✗ Failed to migrate to version v${version}:`, error);
          throw error;
        }
      } else {
        console.log(`Version v${version} does not need migration operations`);
        this.setDatabaseVersion(version, `版本 ${version}`);
      }
    }

    console.log(`Database migration completed, current version v${this.currentVersion}`);
  }

  /**
   * 获取指定版本的迁移函数
   */
  getMigrationFunction(version) {
    const migrations = {
      // 版本 1 - 初始版本（无需迁移）
      // 1: null,
      
      // 版本 2 - 为子任务添加 weight、requiresInput、inputValue 字段
      2: function() {
        // SQLite 不支持 ADD COLUMN IF NOT EXISTS，需要检查列是否存在
        const tableInfo = this.db.prepare('PRAGMA table_info(subtasks)').all();
        const columnNames = tableInfo.map(col => col.name);
        
        if (!columnNames.includes('weight')) {
          this.db.exec('ALTER TABLE subtasks ADD COLUMN weight INTEGER DEFAULT 3;');
        }
        
        if (!columnNames.includes('requires_input')) {
          this.db.exec('ALTER TABLE subtasks ADD COLUMN requires_input INTEGER DEFAULT 0;');
        }
        
        if (!columnNames.includes('input_value')) {
          this.db.exec('ALTER TABLE subtasks ADD COLUMN input_value TEXT;');
        }
      },
      
      // 版本 3 - 为消息表添加 extra_data 字段，为会话表添加 role_id 和 project_ids 字段
      3: function() {
        // 检查并添加 messages 表的 extra_data 字段
        const messagesTableInfo = this.db.prepare('PRAGMA table_info(messages)').all();
        const messagesColumns = messagesTableInfo.map(col => col.name);
        
        if (!messagesColumns.includes('extra_data')) {
          this.db.exec('ALTER TABLE messages ADD COLUMN extra_data TEXT;');
          console.log('✓ 已为 messages 表添加 extra_data 字段');
        }
        
        // 检查并添加 conversations 表的 role_id 和 project_ids 字段
        const conversationsTableInfo = this.db.prepare('PRAGMA table_info(conversations)').all();
        const conversationsColumns = conversationsTableInfo.map(col => col.name);
        
        if (!conversationsColumns.includes('role_id')) {
          this.db.exec('ALTER TABLE conversations ADD COLUMN role_id TEXT;');
          console.log('✓ 已为 conversations 表添加 role_id 字段');
        }
        
        if (!conversationsColumns.includes('project_ids')) {
          this.db.exec('ALTER TABLE conversations ADD COLUMN project_ids TEXT;');
          console.log('✓ 已为 conversations 表添加 project_ids 字段');
        }
      },

      // 版本 4 - 添加情感分析相关表
      4: function() {
        // 这些表已经在 createTables() 中定义，如果表不存在会自动创建
        // 如果表已存在，CREATE TABLE IF NOT EXISTS 会跳过
        console.log('✓ 情感分析相关表已准备就绪');
      },

      // 版本 5 - 为文档表添加多级目录支持字段
      5: function() {
        const tableInfo = this.db.prepare('PRAGMA table_info(documents)').all();
        const columnNames = tableInfo.map(col => col.name);

        // 添加 parent_id 字段（父目录ID，null表示根级）
        if (!columnNames.includes('parent_id')) {
          this.db.exec('ALTER TABLE documents ADD COLUMN parent_id TEXT;');
          console.log('✓ 已为 documents 表添加 parent_id 字段');
        }

        // 添加 type 字段（folder/document）
        if (!columnNames.includes('type')) {
          this.db.exec("ALTER TABLE documents ADD COLUMN type TEXT DEFAULT 'document';");
          console.log('✓ 已为 documents 表添加 type 字段');
        }

        // 添加 order_index 字段（排序索引）
        if (!columnNames.includes('order_index')) {
          this.db.exec('ALTER TABLE documents ADD COLUMN order_index INTEGER DEFAULT 0;');
          console.log('✓ 已为 documents 表添加 order_index 字段');
        }

        // 为现有文档设置默认 order_index
        const docs = this.db.prepare('SELECT id FROM documents WHERE order_index = 0 OR order_index IS NULL').all();
        if (docs.length > 0) {
          const updateStmt = this.db.prepare('UPDATE documents SET order_index = ? WHERE id = ?');
          docs.forEach((doc, index) => {
            updateStmt.run(index, doc.id);
          });
          console.log(`✓ 已为 ${docs.length} 个现有文档设置排序索引`);
        }
      },

      // 版本 6 - 项目分组支持
      6: function() {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS project_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            "order" INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )
        `);

        const projectsTableInfo = this.db.prepare('PRAGMA table_info(projects)').all();
        const projectColumns = projectsTableInfo.map(col => col.name);

        if (!projectColumns.includes('group_id')) {
          this.db.exec('ALTER TABLE projects ADD COLUMN group_id TEXT;');
          console.log('✓ 已为 projects 表添加 group_id 字段');
        }

        this.db.exec('CREATE INDEX IF NOT EXISTS idx_projects_group ON projects(group_id);');
      },

      // 版本 7 - 项目优先级支持
      7: function() {
        const projectsTableInfo = this.db.prepare('PRAGMA table_info(projects)').all();
        const projectColumns = projectsTableInfo.map(col => col.name);

        if (!projectColumns.includes('priority')) {
          this.db.exec("ALTER TABLE projects ADD COLUMN priority TEXT DEFAULT 'medium';");
          console.log('? 已为 projects 表添加 priority 字段');
        }
      },

      // 版本 8 - 任务状态支持（todo/doing/done）
      8: function() {
        const todosTableInfo = this.db.prepare('PRAGMA table_info(todos)').all();
        const todoColumns = todosTableInfo.map(col => col.name);

        if (!todoColumns.includes('status')) {
          this.db.exec("ALTER TABLE todos ADD COLUMN status TEXT DEFAULT 'todo';");
          console.log('? 已为 todos 表添加 status 字段');
        }

        this.db.exec(`
          UPDATE todos
          SET status = CASE WHEN completed = 1 THEN 'done' ELSE 'todo' END
          WHERE status IS NULL OR status = ''
        `);
      },

      // 版本 9 - 任务开始时间支持
      9: function() {
        const todosTableInfo = this.db.prepare('PRAGMA table_info(todos)').all();
        const todoColumns = todosTableInfo.map(col => col.name);

        if (!todoColumns.includes('started_at')) {
          this.db.exec('ALTER TABLE todos ADD COLUMN started_at TEXT;');
          console.log('? 已为 todos 表添加 started_at 字段');
        }

        this.db.exec(`
          UPDATE todos
          SET started_at = created_at
          WHERE (status = 'doing' OR status = 'done')
            AND (started_at IS NULL OR started_at = '')
        `);
      },

      // 版本 10 - 任务置顶支持
      10: function() {
        const todosTableInfo = this.db.prepare('PRAGMA table_info(todos)').all();
        const todoColumns = todosTableInfo.map(col => col.name);

        if (!todoColumns.includes('pinned')) {
          this.db.exec('ALTER TABLE todos ADD COLUMN pinned INTEGER DEFAULT 0;');
          console.log('? 已为 todos 表添加 pinned 字段');
        }
      },

      // 版本 11 - 密码本支持
      11: function() {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS password_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            "order" INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )
        `);

        this.db.exec(`
          CREATE TABLE IF NOT EXISTS password_entries (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            account TEXT NOT NULL,
            password TEXT NOT NULL,
            totp_secret TEXT,
            website TEXT,
            note TEXT,
            "order" INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (group_id) REFERENCES password_groups(id) ON DELETE CASCADE
          )
        `);

        this.db.exec('CREATE INDEX IF NOT EXISTS idx_password_entries_group ON password_entries(group_id);');
      },

      // 版本 12 - SSH 连接器支持
      12: function() {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS ssh_connections (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            host TEXT NOT NULL,
            port INTEGER DEFAULT 22,
            username TEXT,
            proxy_type TEXT DEFAULT 'none',
            proxy_host TEXT,
            proxy_port INTEGER,
            proxy_username TEXT,
            private_key_path TEXT,
            password TEXT,
            remote_command TEXT,
            note TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            last_connected_at TEXT
          )
        `);

        this.db.exec('CREATE INDEX IF NOT EXISTS idx_ssh_connections_last_connected ON ssh_connections(last_connected_at DESC);');
      },

      // 版本 13 - SSH 代理支持（SOCKS5）
      13: function() {
        const tableInfo = this.db.prepare('PRAGMA table_info(ssh_connections)').all();
        const columnNames = tableInfo.map(col => col.name);

        if (!columnNames.includes('proxy_type')) {
          this.db.exec("ALTER TABLE ssh_connections ADD COLUMN proxy_type TEXT DEFAULT 'none';");
        }
        if (!columnNames.includes('proxy_host')) {
          this.db.exec('ALTER TABLE ssh_connections ADD COLUMN proxy_host TEXT;');
        }
        if (!columnNames.includes('proxy_port')) {
          this.db.exec('ALTER TABLE ssh_connections ADD COLUMN proxy_port INTEGER;');
        }
        if (!columnNames.includes('proxy_username')) {
          this.db.exec('ALTER TABLE ssh_connections ADD COLUMN proxy_username TEXT;');
        }
      },

      // 版本 14 - SSH 连接支持保存密码
      14: function() {
        const tableInfo = this.db.prepare('PRAGMA table_info(ssh_connections)').all();
        const columnNames = tableInfo.map(col => col.name);

        if (!columnNames.includes('password')) {
          this.db.exec('ALTER TABLE ssh_connections ADD COLUMN password TEXT;');
        }
      },

      // 版本 15 - 密码本支持 2FA 密钥
      15: function() {
        const tableInfo = this.db.prepare('PRAGMA table_info(password_entries)').all();
        const columnNames = tableInfo.map(col => col.name);

        if (!columnNames.includes('totp_secret')) {
          this.db.exec('ALTER TABLE password_entries ADD COLUMN totp_secret TEXT;');
          console.log('✓ 已为 password_entries 表添加 totp_secret 字段');
        }
      },

      // 版本 16 - SSH 连接器支持堡垒机（GateShell / TOTP / 资产关联）
      16: function() {
        this.ensureSshConnectionsSchema();
        console.log('✓ 已为 ssh_connections 表补充堡垒机与 MFA 字段');
      },

      // 未来的迁移函数在这里添加...
    };

    return migrations[version];
  }

  /**
   * 获取数据库版本历史
   */
  getVersionHistory() {
    try {
      const stmt = this.db.prepare('SELECT * FROM db_version ORDER BY version ASC');
      return stmt.all();
    } catch (error) {
      console.error('获取版本历史失败:', error);
      return [];
    }
  }

  // ==================== 人物画像相关操作 ====================

  /**
   * 获取所有人物
   */
  getPersons() {
    const stmt = this.db.prepare('SELECT * FROM persons ORDER BY updated_at DESC');
    const persons = stmt.all();
    return persons.map(p => ({
      ...p,
      profile: p.profile ? JSON.parse(p.profile) : null,
      createdAt: p.created_at,
      updatedAt: p.updated_at
    }));
  }

  /**
   * 根据ID获取人物
   */
  getPerson(personId) {
    const stmt = this.db.prepare('SELECT * FROM persons WHERE id = ?');
    const person = stmt.get(String(personId));
    if (!person) return null;

    return {
      ...person,
      profile: person.profile ? JSON.parse(person.profile) : null,
      createdAt: person.created_at,
      updatedAt: person.updated_at
    };
  }

  /**
   * 添加人物
   */
  addPerson(person) {
    const stmt = this.db.prepare(`
      INSERT INTO persons (id, name, avatar, profile, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      String(person.id),
      person.name,
      person.avatar || null,
      person.profile ? JSON.stringify(person.profile) : null,
      person.createdAt || new Date().toISOString(),
      new Date().toISOString()
    );
  }

  /**
   * 更新人物
   */
  updatePerson(personId, updates) {
    const fields = [];
    const values = [];

    if (updates.name !== undefined) {
      fields.push('name = ?');
      values.push(updates.name);
    }
    if (updates.avatar !== undefined) {
      fields.push('avatar = ?');
      values.push(updates.avatar);
    }
    if (updates.profile !== undefined) {
      fields.push('profile = ?');
      values.push(JSON.stringify(updates.profile));
    }

    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(personId));

    const stmt = this.db.prepare(`
      UPDATE persons SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除人物（级联删除聊天记录）
   */
  deletePerson(personId) {
    this.db.prepare('DELETE FROM persons WHERE id = ?').run(String(personId));
  }

  // ==================== 聊天记录相关操作 ====================

  /**
   * 获取指定人物的聊天记录
   */
  getChatRecords(personId, limit = 1000) {
    const stmt = this.db.prepare(`
      SELECT * FROM chat_records
      WHERE person_id = ?
      ORDER BY timestamp DESC
      LIMIT ?
    `);
    const records = stmt.all(String(personId), limit);
    return records.map(r => ({
      id: r.id,
      personId: r.person_id,
      sender: r.sender,
      content: r.content,
      emotion: r.emotion,
      timestamp: r.timestamp,
      createdAt: r.created_at
    }));
  }

  /**
   * 添加聊天记录
   */
  addChatRecord(record) {
    const stmt = this.db.prepare(`
      INSERT INTO chat_records (id, person_id, sender, content, emotion, timestamp, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      String(record.id),
      String(record.personId),
      record.sender,
      record.content,
      record.emotion || null,
      record.timestamp || new Date().toISOString(),
      new Date().toISOString()
    );
  }

  /**
   * 批量添加聊天记录
   */
  addChatRecords(records) {
    const transaction = this.db.transaction(() => {
      records.forEach(record => {
        this.addChatRecord(record);
      });
    });
    transaction();
  }

  /**
   * 删除聊天记录
   */
  deleteChatRecord(recordId) {
    this.db.prepare('DELETE FROM chat_records WHERE id = ?').run(String(recordId));
  }

  /**
   * 清空指定人物的所有聊天记录
   */
  clearChatRecords(personId) {
    this.db.prepare('DELETE FROM chat_records WHERE person_id = ?').run(String(personId));
  }

  // ==================== 日记相关操作 ====================

  /**
   * 获取所有日记
   */
  getDiaries(personId = null, limit = 100) {
    let stmt;
    let diaries;

    if (personId) {
      stmt = this.db.prepare(`
        SELECT * FROM diaries
        WHERE person_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `);
      diaries = stmt.all(String(personId), limit);
    } else {
      stmt = this.db.prepare(`
        SELECT * FROM diaries
        ORDER BY created_at DESC
        LIMIT ?
      `);
      diaries = stmt.all(limit);
    }

    return diaries.map(d => ({
      id: d.id,
      personId: d.person_id,
      title: d.title,
      content: d.content,
      emotion: d.emotion,
      tags: d.tags ? JSON.parse(d.tags) : [],
      createdAt: d.created_at,
      updatedAt: d.updated_at
    }));
  }

  /**
   * 添加日记
   */
  addDiary(diary) {
    const stmt = this.db.prepare(`
      INSERT INTO diaries (id, person_id, title, content, emotion, tags, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      String(diary.id),
      diary.personId ? String(diary.personId) : null,
      diary.title || null,
      diary.content,
      diary.emotion || null,
      diary.tags ? JSON.stringify(diary.tags) : null,
      diary.createdAt || new Date().toISOString(),
      new Date().toISOString()
    );
  }

  /**
   * 更新日记
   */
  updateDiary(diaryId, updates) {
    const fields = [];
    const values = [];

    if (updates.title !== undefined) {
      fields.push('title = ?');
      values.push(updates.title);
    }
    if (updates.content !== undefined) {
      fields.push('content = ?');
      values.push(updates.content);
    }
    if (updates.emotion !== undefined) {
      fields.push('emotion = ?');
      values.push(updates.emotion);
    }
    if (updates.tags !== undefined) {
      fields.push('tags = ?');
      values.push(JSON.stringify(updates.tags));
    }
    if (updates.personId !== undefined) {
      fields.push('person_id = ?');
      values.push(updates.personId ? String(updates.personId) : null);
    }

    fields.push('updated_at = ?');
    values.push(new Date().toISOString());
    values.push(String(diaryId));

    const stmt = this.db.prepare(`
      UPDATE diaries SET ${fields.join(', ')} WHERE id = ?
    `);
    stmt.run(...values);
  }

  /**
   * 删除日记
   */
  deleteDiary(diaryId) {
    this.db.prepare('DELETE FROM diaries WHERE id = ?').run(String(diaryId));
  }
}

module.exports = TodoXDatabase;

