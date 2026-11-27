// Mock for Obsidian API

export class TFile {
  path: string;
  name: string;
  basename: string;
  extension: string;
  parent: TFolder | null;

  constructor(path: string) {
    this.path = path;
    this.name = path.split('/').pop() || path;
    this.extension = this.name.split('.').pop() || '';
    this.basename = this.name.replace(`.${this.extension}`, '');
    this.parent = null;
  }
}

export class TFolder {
  path: string;
  name: string;
  children: (TFile | TFolder)[] = [];
  parent: TFolder | null = null;

  constructor(path: string) {
    this.path = path;
    this.name = path.split('/').pop() || path;
  }
}

export class TAbstractFile {
  path: string;
  name: string;

  constructor(path: string) {
    this.path = path;
    this.name = path.split('/').pop() || path;
  }
}

export class Notice {
  constructor(message: string, timeout?: number) {
    // Mock notice
  }
  hide() {}
}

export class App {
  vault = new Vault();
  metadataCache = new MetadataCache();
  workspace = new Workspace();
}

export class Vault {
  private files: Map<string, ArrayBuffer | string> = new Map();

  static recurseChildren(root: TFolder, cb: (file: TFile | TFolder) => void): void {
    const stack: (TFile | TFolder)[] = [root];
    while (stack.length > 0) {
      const child = stack.pop()!;
      cb(child);
      if (child instanceof TFolder) stack.push(...child.children);
    }
  }

  async read(file: TFile): Promise<string> {
    const content = this.files.get(file.path);
    if (typeof content === 'string') return content;
    throw new Error('File not found');
  }

  async readBinary(file: TFile): Promise<ArrayBuffer> {
    const content = this.files.get(file.path);
    if (content instanceof ArrayBuffer) return content;
    if (typeof content === 'string') {
      const encoder = new TextEncoder();
      return encoder.encode(content).buffer;
    }
    throw new Error('File not found');
  }

  async createBinary(path: string, data: ArrayBuffer): Promise<TFile> {
    this.files.set(path, data);
    return new TFile(path);
  }

  async modifyBinary(file: TFile, data: ArrayBuffer): Promise<void> {
    this.files.set(file.path, data);
  }

  async createFolder(path: string): Promise<void> {
    // Mock folder creation
  }

  async trash(file: TAbstractFile, system: boolean): Promise<void> {
    this.files.delete(file.path);
  }

  getAbstractFileByPath(path: string): TAbstractFile | null {
    if (this.files.has(path)) {
      return new TFile(path);
    }
    return null;
  }

  getFiles(): TFile[] {
    return Array.from(this.files.keys()).map(path => new TFile(path));
  }

  getMarkdownFiles(): TFile[] {
    return this.getFiles().filter(f => f.extension === 'md');
  }

  // Test helper
  _setFile(path: string, content: ArrayBuffer | string): void {
    this.files.set(path, content);
  }
}

export class MetadataCache {
  getFirstLinkpathDest(linkpath: string, sourcePath: string): TFile | null {
    return null;
  }

  getFileCache(file: TFile): { frontmatter?: Record<string, any> } | null {
    return null;
  }
}

export class Workspace {
  on(event: string, callback: Function): { unload: () => void } {
    return { unload: () => {} };
  }

  getActiveFile(): TFile | null {
    return null;
  }

  getLeaf(): WorkspaceLeaf {
    return new WorkspaceLeaf();
  }
}

export class WorkspaceLeaf {
  view: any = null;

  async setViewState(state: any): Promise<void> {}
}

export class ItemView {
  app: App;
  containerEl: HTMLElement;

  constructor(leaf: WorkspaceLeaf) {
    this.app = new App();
    this.containerEl = document.createElement('div');
  }

  getViewType(): string { return ''; }
  getDisplayText(): string { return ''; }
  getIcon(): string { return ''; }
}

export class Plugin {
  app: App;

  constructor(app: App, manifest: any) {
    this.app = app;
  }

  async loadData(): Promise<any> { return {}; }
  async saveData(data: any): Promise<void> {}

  addCommand(command: any): void {}
  addSettingTab(tab: any): void {}
  registerView(type: string, factory: Function): void {}
  registerExtensions(extensions: string[], type: string): void {}
  registerEvent(event: any): void {}
}

export class PluginSettingTab {
  app: App;
  plugin: Plugin;
  containerEl: HTMLElement;

  constructor(app: App, plugin: Plugin) {
    this.app = app;
    this.plugin = plugin;
    this.containerEl = document.createElement('div');
  }

  display(): void {}
  hide(): void {}
}

export class Modal {
  app: App;
  contentEl: HTMLElement;

  constructor(app: App) {
    this.app = app;
    this.contentEl = document.createElement('div');
  }

  open(): void {}
  close(): void {}
  onOpen(): void {}
  onClose(): void {}
}

export class Menu {
  addItem(callback: (item: MenuItem) => void): this {
    callback(new MenuItem());
    return this;
  }

  addSeparator(): this {
    return this;
  }

  showAtMouseEvent(event: MouseEvent): void {}
}

export class MenuItem {
  setTitle(title: string): this { return this; }
  setIcon(icon: string): this { return this; }
  onClick(callback: () => void): this { return this; }
}

export class Component {
  load(): void {}
  unload(): void {}
}

export class MarkdownRenderer {
  static async render(
    app: App,
    markdown: string,
    el: HTMLElement,
    sourcePath: string,
    component: Component
  ): Promise<void> {
    el.innerHTML = markdown;
  }
}

export function debounce<T extends (...args: any[]) => any>(
  fn: T,
  delay: number,
  immediate?: boolean
): T {
  return fn;
}

export async function loadPdfJs(): Promise<any> {
  throw new Error('PDF.js is not available in tests');
}

export function getLanguage(): string {
  return 'en';
}
