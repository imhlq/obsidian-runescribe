import {
  App,
  ButtonComponent,
  ItemView,
  Menu,
  Modal,
  Notice,
  PluginSettingTab,
  Setting,
  Plugin,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf
} from "obsidian";
import {
  DEFAULT_SETTINGS,
  CjkLocale,
  TermFrequency,
  TextStats,
  TOP_TERM_LIMIT,
  WordStatsSettings,
  countMarkdown,
  mergeTextStats,
  settingsCacheKey
} from "./src/stats";

const VIEW_TYPE_WORD_STATS = "runescribe-view";
const MARKDOWN_EXTENSION = "md";

interface WordStats {
  scopeName: string;
  fileCount: number;
  totalWords: number;
  englishWords: number;
  cjkWords: number;
  numberTokens: number;
  uniqueTerms: number;
  characterCount: number;
  readingWordsPerMinute: number;
  frequencies: TermFrequency[];
}

interface CachedFileStats {
  mtime: number;
  size: number;
  settingsKey: string;
  stats: TextStats;
}

interface ScopeChoice {
  id: "active-file" | "active-folder" | "vault";
  label: string;
}

const SCOPE_CHOICES: ScopeChoice[] = [
  { id: "active-file", label: "Active file" },
  { id: "active-folder", label: "Active folder" },
  { id: "vault", label: "Vault" }
];

export default class WordStatsPlugin extends Plugin {
  settings: WordStatsSettings = { ...DEFAULT_SETTINGS };
  private fileStatsCache = new Map<string, CachedFileStats>();

  async onload(): Promise<void> {
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(await this.loadData())
    };

    this.registerView(
      VIEW_TYPE_WORD_STATS,
      (leaf) => new WordStatsView(leaf, this)
    );
    this.addSettingTab(new WordStatsSettingTab(this.app, this));

    this.addRibbonIcon("bar-chart-3", "Open Rune Scribe", () => {
      this.activateView();
    });

    this.addCommand({
      id: "show-current-file-runescribe-stats",
      name: "Show Rune Scribe stats for current file",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) {
          return false;
        }
        if (!checking) {
          this.showStatsForFile(file);
        }
        return true;
      }
    });

    this.addCommand({
      id: "show-active-folder-runescribe-stats",
      name: "Show Rune Scribe stats for active folder",
      checkCallback: (checking) => {
        const folder = this.getActiveFolder();
        if (!folder) {
          return false;
        }
        if (!checking) {
          this.showStatsForFolder(folder);
        }
        return true;
      }
    });

    this.addCommand({
      id: "open-runescribe-dashboard",
      name: "Open Rune Scribe dashboard",
      callback: () => {
        this.activateView();
      }
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
        if (file instanceof TFile && file.extension === MARKDOWN_EXTENSION) {
          menu.addItem((item) => {
            item
              .setTitle("Rune Scribe stats")
              .setIcon("bar-chart-3")
              .onClick(() => this.showStatsForFile(file));
          });
        }

        if (file instanceof TFolder) {
          menu.addItem((item) => {
            item
              .setTitle("Rune Scribe stats for folder")
              .setIcon("folder-search")
              .onClick(() => this.showStatsForFolder(file));
          });
        }
      })
    );

    this.registerEvent(this.app.vault.on("modify", (file) => this.clearFileCache(file)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.clearFileCache(file)));
    this.registerEvent(this.app.vault.on("rename", (_file, oldPath) => this.fileStatsCache.delete(oldPath)));
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_WORD_STATS);
  }

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_WORD_STATS)[0] ?? null;

    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) {
        new Notice("Could not open Rune Scribe view.");
        return;
      }
      await leaf.setViewState({ type: VIEW_TYPE_WORD_STATS, active: true });
    }

    workspace.revealLeaf(leaf);
  }

  async showStatsForFile(file: TFile): Promise<void> {
    const stats = await this.buildStatsForFiles([file], file.basename);
    new WordStatsModal(this.app, this, stats).open();
  }

  async showStatsForFolder(folder: TFolder): Promise<void> {
    const files = this.getMarkdownFilesInFolder(folder);
    if (files.length === 0) {
      new Notice("No Markdown files found in that folder.");
      return;
    }

    const stats = await this.buildStatsForFiles(files, folder.path || "Vault");
    new WordStatsModal(this.app, this, stats).open();
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.fileStatsCache.clear();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WORD_STATS)) {
      const view = leaf.view;
      if (view instanceof WordStatsView) {
        await view.refresh();
      }
    }
  }

  async buildStatsForScope(scopeId: ScopeChoice["id"]): Promise<WordStats> {
    if (scopeId === "active-file") {
      const file = this.app.workspace.getActiveFile();
      if (!file) {
        throw new Error("No active Markdown file.");
      }
      return this.buildStatsForFiles([file], file.basename);
    }

    if (scopeId === "active-folder") {
      const folder = this.getActiveFolder();
      if (!folder) {
        throw new Error("No active folder.");
      }
      return this.buildStatsForFiles(
        this.getMarkdownFilesInFolder(folder),
        folder.path || "Vault"
      );
    }

    const files = this.app.vault.getMarkdownFiles();
    return this.buildStatsForFiles(files, "Vault");
  }

  async buildStatsForFiles(files: TFile[], scopeName: string): Promise<WordStats> {
    const stats = mergeTextStats(await Promise.all(files.map((file) => this.getFileStats(file))));

    return {
      scopeName,
      fileCount: files.length,
      totalWords: stats.totalWords,
      englishWords: stats.englishWords,
      cjkWords: stats.cjkWords,
      numberTokens: stats.numberTokens,
      uniqueTerms: stats.uniqueTerms,
      characterCount: stats.characterCount,
      readingWordsPerMinute: this.settings.readingWordsPerMinute,
      frequencies: stats.frequencies
    };
  }

  async exportFrequencies(stats: WordStats): Promise<void> {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `runescribe-${slugify(stats.scopeName)}-${timestamp}.csv`;
    const csv = frequenciesToCsv(stats);
    await this.app.vault.create(filename, csv);
    new Notice(`Exported ${filename}`);
  }

  private async getFileStats(file: TFile): Promise<TextStats> {
    const key = settingsCacheKey(this.settings);
    const cached = this.fileStatsCache.get(file.path);

    if (
      cached &&
      cached.mtime === file.stat.mtime &&
      cached.size === file.stat.size &&
      cached.settingsKey === key
    ) {
      return cached.stats;
    }

    const content = await this.app.vault.cachedRead(file);
    const stats = countMarkdown(content, this.settings);
    this.fileStatsCache.set(file.path, {
      mtime: file.stat.mtime,
      size: file.stat.size,
      settingsKey: key,
      stats
    });
    return stats;
  }

  private clearFileCache(file: TAbstractFile): void {
    if (file instanceof TFile) {
      this.fileStatsCache.delete(file.path);
    }
  }

  getActiveFolder(): TFolder | null {
    const file = this.app.workspace.getActiveFile();
    if (file?.parent) {
      return file.parent;
    }
    return this.app.vault.getRoot();
  }

  getMarkdownFilesInFolder(folder: TFolder): TFile[] {
    const files: TFile[] = [];
    const visit = (node: TFolder): void => {
      for (const child of node.children) {
        if (child instanceof TFolder) {
          visit(child);
        } else if (child instanceof TFile && child.extension === MARKDOWN_EXTENSION) {
          files.push(child);
        }
      }
    };

    visit(folder);
    return files;
  }
}

class WordStatsView extends ItemView {
  private selectedScope: ScopeChoice["id"] = "active-file";
  private plugin: WordStatsPlugin;
  private statusEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private tableEl!: HTMLElement;
  private exportButton!: ButtonComponent;
  private currentStats: WordStats | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: WordStatsPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_WORD_STATS;
  }

  getDisplayText(): string {
    return "Rune Scribe";
  }

  getIcon(): string {
    return "bar-chart-3";
  }

  async onOpen(): Promise<void> {
    const container = this.containerEl.children[1];
    container.empty();
    container.addClass("word-stats-view");

    const toolbar = container.createDiv({ cls: "word-stats-toolbar" });
    const select = toolbar.createEl("select");
    for (const choice of SCOPE_CHOICES) {
      select.createEl("option", {
        text: choice.label,
        value: choice.id
      });
    }
    select.value = this.selectedScope;
    select.addEventListener("change", () => {
      this.selectedScope = select.value as ScopeChoice["id"];
      this.refresh();
    });

    new ButtonComponent(toolbar)
      .setButtonText("Refresh")
      .setIcon("refresh-cw")
      .onClick(() => this.refresh());

    this.exportButton = new ButtonComponent(toolbar)
      .setButtonText("Export CSV")
      .setIcon("download")
      .setDisabled(true)
      .onClick(() => {
        if (this.currentStats) {
          this.plugin.exportFrequencies(this.currentStats);
        }
      });

    this.statusEl = container.createDiv({ cls: "word-stats-muted" });
    this.summaryEl = container.createDiv({ cls: "word-stats-summary" });
    this.tableEl = container.createDiv();

    await this.refresh();
  }

  async refresh(): Promise<void> {
    this.statusEl.setText("Counting...");
    this.summaryEl.empty();
    this.tableEl.empty();
    this.currentStats = null;
    this.exportButton.setDisabled(true);

    try {
      const stats = await this.plugin.buildStatsForScope(this.selectedScope);
      this.currentStats = stats;
      this.exportButton.setDisabled(stats.frequencies.length === 0);
      this.statusEl.setText(`${stats.scopeName} · ${stats.fileCount} file${stats.fileCount === 1 ? "" : "s"}`);
      renderSummary(this.summaryEl, stats);
      renderFrequencyTable(this.tableEl, stats.frequencies.slice(0, TOP_TERM_LIMIT));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not count words.";
      this.statusEl.setText(message);
    }
  }
}

class WordStatsModal extends Modal {
  private stats: WordStats;
  private plugin: WordStatsPlugin;

  constructor(app: App, plugin: WordStatsPlugin, stats: WordStats) {
    super(app);
    this.plugin = plugin;
    this.stats = stats;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: `Rune Scribe: ${this.stats.scopeName}` });
    renderSummary(contentEl.createDiv({ cls: "word-stats-summary" }), this.stats);
    new ButtonComponent(contentEl)
      .setButtonText("Export CSV")
      .setIcon("download")
      .onClick(() => this.plugin.exportFrequencies(this.stats));
    contentEl.createEl("h3", { text: "Top terms" });
    renderFrequencyTable(contentEl.createDiv(), this.stats.frequencies.slice(0, TOP_TERM_LIMIT));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class WordStatsSettingTab extends PluginSettingTab {
  private plugin: WordStatsPlugin;

  constructor(app: App, plugin: WordStatsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Rune Scribe" });

    new Setting(containerEl)
      .setName("Include frontmatter")
      .setDesc("Count YAML frontmatter at the top of notes.")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.includeFrontmatter)
        .onChange(async (value) => {
          this.plugin.settings.includeFrontmatter = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Include code")
      .setDesc("Count fenced code blocks and inline code.")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.includeCode)
        .onChange(async (value) => {
          this.plugin.settings.includeCode = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Include tags")
      .setDesc("Count Obsidian tags as words.")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.includeTags)
        .onChange(async (value) => {
          this.plugin.settings.includeTags = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Include numbers")
      .setDesc("Count numeric tokens such as years and measurements.")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.includeNumbers)
        .onChange(async (value) => {
          this.plugin.settings.includeNumbers = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Count bare wikilink targets")
      .setDesc("Count [[Page name]] text when a link has no display alias.")
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.countBareWikilinkTargets)
        .onChange(async (value) => {
          this.plugin.settings.countBareWikilinkTargets = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("CJK segmentation")
      .setDesc("Choose the locale used for Chinese, Japanese, and Korean word segmentation.")
      .addDropdown((dropdown) => dropdown
        .addOption("auto", "Auto")
        .addOption("zh", "Chinese")
        .addOption("ja", "Japanese")
        .addOption("ko", "Korean")
        .setValue(this.plugin.settings.cjkLocale)
        .onChange(async (value) => {
          this.plugin.settings.cjkLocale = value as CjkLocale;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Reading speed")
      .setDesc("Words per minute for the reading-time estimate.")
      .addText((text) => text
        .setPlaceholder("250")
        .setValue(String(this.plugin.settings.readingWordsPerMinute))
        .onChange(async (value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed > 0) {
            this.plugin.settings.readingWordsPerMinute = parsed;
            await this.plugin.saveSettings();
          }
        }));
  }
}

function renderSummary(container: HTMLElement, stats: WordStats): void {
  container.empty();
  addMetric(container, "Total", formatNumber(stats.totalWords));
  addMetric(container, "English", formatNumber(stats.englishWords));
  addMetric(container, "CJK", formatNumber(stats.cjkWords));
  if (stats.numberTokens > 0) {
    addMetric(container, "Numbers", formatNumber(stats.numberTokens));
  }
  addMetric(container, "Unique", formatNumber(stats.uniqueTerms));
  addMetric(container, "Characters", formatNumber(stats.characterCount));
  addMetric(container, "Reading", `${Math.max(1, Math.ceil(stats.totalWords / stats.readingWordsPerMinute))} min`);
}

function addMetric(container: HTMLElement, label: string, value: string): void {
  const metric = container.createDiv({ cls: "word-stats-metric" });
  metric.createDiv({ cls: "word-stats-metric-label", text: label });
  metric.createDiv({ cls: "word-stats-metric-value", text: value });
}

function renderFrequencyTable(container: HTMLElement, frequencies: TermFrequency[]): void {
  container.empty();

  if (frequencies.length === 0) {
    container.createDiv({ cls: "word-stats-muted", text: "No words found." });
    return;
  }

  const table = container.createEl("table", { cls: "word-stats-table" });
  const thead = table.createEl("thead");
  const headerRow = thead.createEl("tr");
  headerRow.createEl("th", { text: "Term" });
  headerRow.createEl("th", { text: "Type" });
  headerRow.createEl("th", { text: "Count" });

  const tbody = table.createEl("tbody");
  for (const item of frequencies) {
    const row = tbody.createEl("tr");
    row.createEl("td", { text: item.term });
    row.createEl("td", { text: item.kind.toUpperCase() });
    row.createEl("td", { text: formatNumber(item.count) });
  }
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat().format(value);
}

function frequenciesToCsv(stats: WordStats): string {
  const rows = [
    ["scope", stats.scopeName],
    ["files", String(stats.fileCount)],
    ["total", String(stats.totalWords)],
    ["english", String(stats.englishWords)],
    ["cjk", String(stats.cjkWords)],
    ["numbers", String(stats.numberTokens)],
    [],
    ["term", "type", "count"],
    ...stats.frequencies.map((item) => [item.term, item.kind, String(item.count)])
  ];

  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\n");
}

function escapeCsvCell(value = ""): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, "\"\"")}"`;
  }
  return value;
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/gu, "-")
    .replace(/^-+|-+$/g, "");

  return slug || "vault";
}
